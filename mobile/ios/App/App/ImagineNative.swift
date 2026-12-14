import Foundation
import UIKit
import Capacitor
import Security
import SQLite3
import UniformTypeIdentifiers

final class ImagineViewController: CAPBridgeViewController {
    override func capacitorDidLoad() { bridge?.registerPluginInstance(ImagineNative()) }
}
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
private final class StreamRequest {
    let id: String; let attempt: String
    var task: Task<Void, Never>?; var sequence = 0
    let window = DispatchSemaphore(value: 8)
    private let lock = NSLock(); private var pending = Set<Int>(); private var stopped = false
    init(_ id: String, _ attempt: String) { self.id=id; self.attempt=attempt }
    func isStopped() -> Bool { lock.lock(); defer { lock.unlock() }; return stopped }
    func addPending(_ seq: Int) { lock.lock(); pending.insert(seq); lock.unlock() }
    func ack(_ seq: Int) { lock.lock(); let existed=pending.remove(seq) != nil; lock.unlock(); if existed { window.signal() } }
    func stop() { lock.lock(); stopped=true; lock.unlock(); task?.cancel(); for _ in 0..<8 { window.signal() } }
}

@objc(ImagineNative)
public final class ImagineNative: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "ImagineNative"
    public let jsName = "ImagineNative"
    public let pluginMethods: [CAPPluginMethod] = ["dbOpen","dbQuery","dbCommit","saveCredential","deleteCredential","hasCredential","startRequest","cancelRequest","ackRequest","pickFile","openLink"].map { CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise) }
    private var db: OpaquePointer?
    private let database = DispatchQueue(label:"studio.imagine.database")
    private let tables: Set<String> = ["novels","sessions","documents","messages","revisions","revision_snapshots","runs","run_steps","tool_receipts","run_transcripts","message_revisions","pi_entries","drafts","providers","ui_state"]
    private let requestLock = NSLock(); private var requests: [String:StreamRequest] = [:]
    private var pickerCall: CAPPluginCall?
    private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    private func failure(_ text: String) -> NSError { NSError(domain:"Imagine",code:1,userInfo:[NSLocalizedDescriptionKey:text]) }
    public override func load() { NotificationCenter.default.addObserver(self,selector:#selector(background),name:UIApplication.willResignActiveNotification,object:nil) }
    @objc private func background() { requestLock.lock(); let active=Array(requests.values); requestLock.unlock(); active.forEach { self.emit($0,"error",["message":"应用已切到后台，生成已暂停","interrupted":true]);$0.stop() } }
    private func statement(_ sql:String,_ args:[Any]=[]) throws -> OpaquePointer {
        var st: OpaquePointer?; guard sqlite3_prepare_v2(db,sql,-1,&st,nil)==SQLITE_OK,let result=st else { throw failure("数据库语句失败") }
        for (index,arg) in args.enumerated() { let i=Int32(index+1); if let n=arg as? Int64 { sqlite3_bind_int64(result,i,n) } else if let n=arg as? Int { sqlite3_bind_int64(result,i,Int64(n)) } else { sqlite3_bind_text(result,i,String(describing:arg),-1,transient) } }
        return result
    }
    private func execute(_ sql:String,_ args:[Any]=[]) throws { let st=try statement(sql,args); defer { sqlite3_finalize(st) }; guard sqlite3_step(st)==SQLITE_DONE else { throw failure("数据提交失败") } }
    private func text(_ st:OpaquePointer,_ index:Int32)->String { guard let p=sqlite3_column_text(st,index) else{return ""};return String(cString:p) }
    @objc func dbOpen(_ call:CAPPluginCall) { database.async { do {
        if self.db != nil { call.resolve();return }
        var folder=try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true).appendingPathComponent("Imagine",isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        var resource=URLResourceValues();resource.isExcludedFromBackup=true;try folder.setResourceValues(resource)
        guard sqlite3_open(folder.appendingPathComponent("imagine.db").path,&self.db)==SQLITE_OK else { throw self.failure("无法打开数据库") }
        let v=try self.statement("PRAGMA user_version");sqlite3_step(v);let version=sqlite3_column_int(v,0);sqlite3_finalize(v);if version>3 { throw self.failure("数据版本较新，不能降级打开") }
        let check=try self.statement("PRAGMA quick_check");sqlite3_step(check);let valid=self.text(check,0)=="ok";sqlite3_finalize(check);if !valid { throw self.failure("数据库校验失败，原文件已保留") }
        if version>0 && version<3 {
            sqlite3_close(self.db);self.db=nil
            let file=folder.appendingPathComponent("imagine.db"),backup=folder.appendingPathComponent("imagine.db.pre-pi-v3.bak")
            if !FileManager.default.fileExists(atPath:backup.path) {try FileManager.default.copyItem(at:file,to:backup)}
            guard sqlite3_open(file.path,&self.db)==SQLITE_OK else {throw self.failure("升级后无法打开数据库")}
        }
        try self.execute("PRAGMA synchronous=FULL");try self.execute("PRAGMA foreign_keys=ON");try self.execute("BEGIN IMMEDIATE")
        do {for table in self.tables {let child=["sessions","documents","messages","revisions","revision_snapshots","runs","run_steps","tool_receipts","run_transcripts","message_revisions","pi_entries"].contains(table);var extra=table=="documents" ? ",pathKey TEXT NOT NULL,UNIQUE(owner,pathKey)":"";if child {extra += ",FOREIGN KEY(owner) REFERENCES novels(id) DEFERRABLE INITIALLY DEFERRED"};try self.execute("CREATE TABLE IF NOT EXISTS \(table) (id TEXT PRIMARY KEY,owner TEXT NOT NULL DEFAULT '',position INTEGER NOT NULL DEFAULT 0,json TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1\(extra))");try self.execute("CREATE INDEX IF NOT EXISTS \(table)_owner_position ON \(table)(owner,position)")};try self.execute("PRAGMA user_version=3");try self.execute("COMMIT")} catch {try? self.execute("ROLLBACK");throw error}
        call.resolve()
    }catch{sqlite3_close(self.db);self.db=nil;call.reject(error.localizedDescription)} } }
    @objc func dbQuery(_ call:CAPPluginCall) { database.async {do {
        guard self.db != nil,let table=call.getString("table"),self.tables.contains(table) else {throw self.failure("数据库未打开或表不存在")}
        var whereSQL="1=1";var args:[Any]=[]
        for key in ["id","owner"] {if let value=call.getString(key){whereSQL += " AND \(key)=?";args.append(value)}}
        if let prefix=call.getString("prefix"){whereSQL += " AND substr(id,1,?)=?";args.append(prefix.count);args.append(prefix)}
        if let before=call.getDouble("before"){whereSQL += " AND position<?";args.append(Int64(before))}
        let order=call.getBool("descending",false) ? "DESC":"ASC"
        let st=try self.statement("SELECT id,owner,position,json,version FROM \(table) WHERE \(whereSQL) ORDER BY position \(order)",args);defer{sqlite3_finalize(st)}
        var rows:[[String:Any]]=[];let session=call.getString("sessionId"),limit=call.getInt("limit",Int.max)
        while sqlite3_step(st)==SQLITE_ROW && rows.count<limit {var json=self.text(st,3);if let status=call.getString("status"){let value=try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any];if value?["status"] as? String != status{continue}};if let session=session {let value=try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any];if value?["sessionId"] as? String != session {continue}}
            if let omit=call.getArray("omit",String.self){var value=try JSONSerialization.jsonObject(with:Data(json.utf8)) as! [String:Any];for field in omit {if field=="content"{value["contentLength"]=(value["content"] as? String ?? "").utf16.count};value.removeValue(forKey:field)};json=String(data:try JSONSerialization.data(withJSONObject:value),encoding:.utf8)!}
            rows.append(["id":self.text(st,0),"owner":self.text(st,1),"position":sqlite3_column_int64(st,2),"json":json,"version":sqlite3_column_int64(st,4)])}
        call.resolve(["rows":rows])
    }catch{call.reject(error.localizedDescription)} } }
    @objc func dbCommit(_ call:CAPPluginCall) { database.async {do {
        guard self.db != nil,let ops=call.getArray("ops",JSObject.self) else {throw self.failure("数据参数不正确")}
        let guardRow=call.getObject("guard"),id=guardRow?["id"] as? String,version=(guardRow?["version"] as? NSNumber)?.int64Value ?? 0
        try self.execute("BEGIN IMMEDIATE")
        do {if let id=id {let st=try self.statement("SELECT version FROM novels WHERE id=?",[id]);let current=sqlite3_step(st)==SQLITE_ROW ? sqlite3_column_int64(st,0):0;sqlite3_finalize(st);if current != version {throw self.failure("数据版本冲突")}}
            var wrote=false
            for op in ops {guard let table=op["table"] as? String,self.tables.contains(table),let rowId=op["id"] as? String else {throw self.failure("数据表或记录不正确")}
                if op["delete"] as? Bool == true {try self.execute("DELETE FROM \(table) WHERE id=?",[rowId]);continue}
                guard let json=op["json"] as? String else {throw self.failure("缺少数据")};_ = try JSONSerialization.jsonObject(with:Data(json.utf8))
                let isGuard=table=="novels" && rowId==id
                var args:[Any]=[rowId,op["owner"] as? String ?? "",op["position"] as? Int ?? 0,json,isGuard ? version+1:1];var columns="(id,owner,position,json,version) VALUES(?,?,?,?,?)";if table=="documents" {let value=try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any];guard let path=value?["path"] as? String else{throw self.failure("缺少文稿路径")};args.append(path.precomposedStringWithCanonicalMapping.lowercased());columns="(id,owner,position,json,version,pathKey) VALUES(?,?,?,?,?,?)"};let find=try self.statement("SELECT 1 FROM \(table) WHERE id=?",[rowId]);let exists=sqlite3_step(find)==SQLITE_ROW;sqlite3_finalize(find);if exists {args.append(rowId);try self.execute("UPDATE \(table) SET id=?,owner=?,position=?,json=?,version=?"+(table=="documents" ? ",pathKey=?":"")+" WHERE id=?",args)}else{try self.execute("INSERT INTO \(table)"+columns,args)};if isGuard {wrote=true}
            }
            if let id=id,!wrote {try self.execute("UPDATE novels SET version=version+1 WHERE id=?",[id])}
            try self.execute("COMMIT")
        } catch {try? self.execute("ROLLBACK");throw error};call.resolve()
    }catch{call.reject(error.localizedDescription)} } }
    private func keyQuery(_ id:String)->[String:Any] { [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"studio.imagine.mobile.api",kSecAttrAccount as String:id] }
    private func credential(_ id:String)throws->[String:Any] {var q=keyQuery(id);q[kSecReturnData as String]=true;var result:CFTypeRef?;guard SecItemCopyMatching(q as CFDictionary,&result)==errSecSuccess,let data=result as? Data,let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else {throw failure("请重新填写 API Key")};return value}
    private func endpoint(_ p:[String:Any])throws->URL {guard let raw=p["baseUrl"] as? String,let u=URLComponents(string:raw),u.scheme=="https",u.host != nil,u.user==nil,u.password==nil,u.query==nil,u.fragment==nil,let proto=p["protocol"] as? String,["openai","anthropic"].contains(proto) else {throw failure("模型地址必须是 HTTPS")};let suffix=proto=="anthropic" ? "/messages":"/chat/completions";let base=raw.replacingOccurrences(of:"/+$",with:"",options:.regularExpression);guard let url=URL(string:base.hasSuffix(suffix) ? base:base+suffix) else {throw failure("模型地址无效")};return url}
    @objc func saveCredential(_ call:CAPPluginCall) {do {guard let p=call.getObject("provider"),let id=p["id"] as? String,let key=call.getString("apiKey"),!key.isEmpty,key.count<=4000 else {throw failure("请填写 API Key")};_ = try endpoint(p);let data=try JSONSerialization.data(withJSONObject:["provider":p,"key":key]);let q=keyQuery(id);let status=SecItemUpdate(q as CFDictionary,[kSecValueData as String:data] as CFDictionary);if status==errSecItemNotFound {var add=q;add[kSecValueData as String]=data;add[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly;guard SecItemAdd(add as CFDictionary,nil)==errSecSuccess else {throw failure("密钥保存失败")}} else if status != errSecSuccess {throw failure("密钥保存失败")};call.resolve()}catch{call.reject(error.localizedDescription)} }
    @objc func deleteCredential(_ call:CAPPluginCall) {let status=SecItemDelete(keyQuery(call.getString("providerId") ?? "") as CFDictionary);if status==errSecSuccess || status==errSecItemNotFound {call.resolve()}else{call.reject("密钥删除失败")} }
    @objc func hasCredential(_ call:CAPPluginCall) {call.resolve(["hasKey":(try? credential(call.getString("providerId") ?? "")) != nil])}
    private func emit(_ r:StreamRequest,_ type:String,_ values:[String:Any]=[:]) {if r.isStopped(){return};var e=values;e["requestId"]=r.id;e["attemptId"]=r.attempt;e["seq"]=r.sequence;e["type"]=type;r.sequence += 1;notifyListeners("httpEvent",data:e)}
    private func findRequest(_ id:String)->StreamRequest? {requestLock.lock();defer{requestLock.unlock()};return requests[id]}
    private func removeRequest(_ id:String){requestLock.lock();requests.removeValue(forKey:id);requestLock.unlock()}
    @objc func startRequest(_ call:CAPPluginCall) {
        guard let id=call.getString("requestId"),let body=call.getString("body"),body.utf8.count<=16000000,let provider=call.getString("providerId") else {call.reject("请求参数不正确");return}
        let r=StreamRequest(id,call.getString("attemptId") ?? "");requestLock.lock();if requests[id] != nil {requestLock.unlock();call.reject("请求重复");return};requests[id]=r;requestLock.unlock();call.resolve()
        r.task=Task.detached { [weak self] in guard let self=self else{return};defer{self.removeRequest(id)}
            let session=URLSession(configuration:.ephemeral,delegate:NoRedirect(),delegateQueue:nil);defer{session.invalidateAndCancel()}
            do {let c=try self.credential(provider);guard let p=c["provider"] as? [String:Any],let key=c["key"] as? String else{throw self.failure("密钥不可用")};if let expected=call.getObject("provider"),try self.endpoint(expected) != self.endpoint(p) {throw self.failure("运行期间模型服务配置已变化，请停止后重新发送")};var request=URLRequest(url:try self.endpoint(p));request.httpMethod="POST";request.httpBody=Data(body.utf8);request.timeoutInterval=180;request.setValue("application/json",forHTTPHeaderField:"Content-Type")
                if p["protocol"] as? String=="anthropic"{request.setValue(key,forHTTPHeaderField:"x-api-key");request.setValue("2023-06-01",forHTTPHeaderField:"anthropic-version")}else{request.setValue("Bearer "+key,forHTTPHeaderField:"Authorization")}
                try Task.checkCancellation();let (bytes,response)=try await session.bytes(for:request);guard let http=response as? HTTPURLResponse else{throw self.failure("响应无效")};if (300..<400).contains(http.statusCode){throw self.failure("服务重定向已拒绝")}
                self.emit(r,"headers",["status":http.statusCode,"contentType":http.value(forHTTPHeaderField:"Content-Type") ?? "text/event-stream"])
                if (200..<300).contains(http.statusCode){var chunk=Data();var total=0;var last=Date();for try await byte in bytes {if r.isStopped(){throw CancellationError()};chunk.append(byte);total += 1;if total>20_000_000 {throw self.failure("响应超过上限（20 MB）")};if chunk.count>=4096 || Date().timeIntervalSince(last)>0.04 {try self.emitChunk(r,chunk);chunk.removeAll(keepingCapacity:true);last=Date()}};if !chunk.isEmpty {try self.emitChunk(r,chunk)}}
                self.emit(r,"end")
            }catch{self.emit(r,"error",["message":"无法完成模型请求，请检查网络、密钥和服务地址"])}
        }
    }
    private func emitChunk(_ r:StreamRequest,_ data:Data)throws {guard r.window.wait(timeout:.now()+30) == .success else {throw failure("流式队列超时")};if r.isStopped(){throw CancellationError()};r.addPending(r.sequence);emit(r,"bytes",["data":data.base64EncodedString()])}
    @objc func ackRequest(_ call:CAPPluginCall){findRequest(call.getString("requestId") ?? "")?.ack(call.getInt("seq") ?? -1);call.resolve()}
    @objc func cancelRequest(_ call:CAPPluginCall){findRequest(call.getString("requestId") ?? "")?.stop();call.resolve()}
    @objc func pickFile(_ call:CAPPluginCall){DispatchQueue.main.async {if self.pickerCall != nil{call.reject("已有文件选择窗口");return};self.pickerCall=call;let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.zip,.data],asCopy:true);picker.delegate=self;self.bridge?.viewController?.present(picker,animated:true)}}
    public func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){pickerCall?.resolve(["cancelled":true]);pickerCall=nil}
    public func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){guard let call=pickerCall,let url=urls.first else{return};pickerCall=nil;DispatchQueue.global(qos:.userInitiated).async {let access=url.startAccessingSecurityScopedResource();defer{if access{url.stopAccessingSecurityScopedResource()}};do{let size=try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0;if size>100000000 {throw self.failure("文件超过 100 MB")};let data=try Data(contentsOf:url);if data.count>100000000{throw self.failure("文件超过 100 MB")};call.resolve(["data":data.base64EncodedString(),"name":url.lastPathComponent])}catch{call.reject("无法读取导入文件")}}}
    @objc func openLink(_ call:CAPPluginCall){guard let raw=call.getString("url"),let url=URL(string:raw),["https","http"].contains(url.scheme ?? "") else{call.reject("链接协议不支持");return};DispatchQueue.main.async {UIApplication.shared.open(url);call.resolve()}}
}
