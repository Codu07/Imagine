package studio.imagine.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import org.json.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.*;

@CapacitorPlugin(name="ImagineNative")
public class ImagineNativePlugin extends Plugin {
 private final ExecutorService dbThread=Executors.newSingleThreadExecutor();
 private final ExecutorService network=Executors.newCachedThreadPool();
 private SQLiteDatabase db;
 private final Set<String> tables=new HashSet<>(Arrays.asList("novels","sessions","documents","messages","revisions","revision_snapshots","runs","run_steps","tool_receipts","run_transcripts","message_revisions","pi_entries","drafts","providers","ui_state"));
 private final ConcurrentHashMap<String,Request> requests=new ConcurrentHashMap<>();
 private static class Request { volatile HttpsURLConnection connection; volatile boolean cancelled=false; int seq=0; String id,attempt; Semaphore window=new Semaphore(8); Set<Integer> pending=ConcurrentHashMap.newKeySet(); }
 private String table(PluginCall call)throws Exception{String t=call.getString("table");if(!tables.contains(t))throw new Exception("未知数据表");return t;}
 private void database(PluginCall call, Runnable task){dbThread.execute(()->{try{if(db==null)throw new IllegalStateException("数据库未打开");task.run();}catch(Exception e){call.reject("本地数据操作失败："+e.getMessage());}});}
 private String readJson(String table,String id,String column,long size)throws Exception {
  StringBuilder result=new StringBuilder();
  for(long offset=1;offset<=size;offset+=131072)try(Cursor c=db.rawQuery("SELECT substr("+column+",?,131072) FROM "+table+" WHERE id=?",new String[]{String.valueOf(offset),id})){
   if(!c.moveToFirst())throw new Exception("记录读取失败");result.append(c.getString(0));
  }
  return result.toString();
 }
 private List<String> heavyFields(String table){
  switch(table){
   case "documents":return Arrays.asList("content");
   case "messages":return Arrays.asList("reasoningContent");
   case "sessions":return Arrays.asList("styleGuide");
   case "runs":return Arrays.asList("transcript","observed","interruptedThinking");
   case "revisions":return Arrays.asList("snapshot","changes");
   case "run_steps":return Arrays.asList("step.observed");
   case "tool_receipts":return Arrays.asList("receipt.observation");
   case "novels":return Arrays.asList("messageRevisions");
   default:return Collections.emptyList();
  }
 }
 private void omitField(JSONObject value,String field)throws Exception{
  if(field.equals("content")&&value.has("content"))value.put("contentLength",value.optString("content").length());
  if(field.contains(".")){String[] parts=field.split("\\.",2);JSONObject nested=value.optJSONObject(parts[0]);if(nested!=null)nested.remove(parts[1]);}else value.remove(field);
 }
 private ContentValues indexes(String table,JSONObject value)throws Exception{
  ContentValues values=new ContentValues();values.put("sessionId",value.optString("sessionId",""));values.put("status",value.optString("status",""));
  JSONObject summary=heavyFields(table).isEmpty()?new JSONObject():new JSONObject(value.toString());
  for(String field:heavyFields(table))omitField(summary,field);
  values.put("summary",summary.toString());return values;
 }
 @PluginMethod public void dbOpen(PluginCall call){dbThread.execute(()->{try{
  if(db!=null){call.resolve();return;}
  File file=getContext().getDatabasePath("imagine.db");file.getParentFile().mkdirs();db=SQLiteDatabase.openOrCreateDatabase(file,null);
  int version=db.getVersion();if(version>3)throw new Exception("数据版本较新，不能降级打开");
  try(Cursor c=db.rawQuery("PRAGMA quick_check",null)){if(!c.moveToFirst()||!"ok".equals(c.getString(0)))throw new Exception("数据库校验失败，原文件已保留");}
  if(version>0 && version<3){
   // Closing SQLite checkpoints any WAL before making the upgrade backup.
   db.close();db=null;File backup=new File(file.getPath()+".pre-pi-v3.bak");
   if(!backup.exists()){File tmp=new File(backup.getPath()+".tmp");try(FileInputStream in=new FileInputStream(file);FileOutputStream out=new FileOutputStream(tmp)){byte[] bytes=new byte[65536];int n;while((n=in.read(bytes))!=-1)out.write(bytes,0,n);out.getFD().sync();}if(!tmp.renameTo(backup))throw new Exception("升级备份失败");}
   db=SQLiteDatabase.openOrCreateDatabase(file,null);
  }
  db.execSQL("PRAGMA foreign_keys=ON");db.execSQL("PRAGMA synchronous=FULL");
  db.beginTransaction();try{
   for(String t:tables){
    boolean child=Arrays.asList("sessions","documents","messages","revisions","revision_snapshots","runs","run_steps","tool_receipts","run_transcripts","message_revisions","pi_entries").contains(t);
    String extra=t.equals("documents")?", pathKey TEXT NOT NULL, UNIQUE(owner,pathKey)":"";if(child)extra+=", FOREIGN KEY(owner) REFERENCES novels(id) DEFERRABLE INITIALLY DEFERRED";
    db.execSQL("CREATE TABLE IF NOT EXISTS "+t+" (id TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1"+extra+")");
    Set<String> columns=new HashSet<>();try(Cursor c=db.rawQuery("PRAGMA table_info("+t+")",null)){while(c.moveToNext())columns.add(c.getString(1));}
    for(String field:Arrays.asList("summary","sessionId","status"))if(!columns.contains(field))db.execSQL("ALTER TABLE "+t+" ADD COLUMN "+field+" TEXT");
    if(version<2)try(Cursor c=db.rawQuery("SELECT id,length(json) FROM "+t+" WHERE summary IS NULL",null)){while(c.moveToNext()){String id=c.getString(0);db.update(t,indexes(t,new JSONObject(readJson(t,id,"json",c.getLong(1)))),"id=?",new String[]{id});}}
    db.execSQL("CREATE INDEX IF NOT EXISTS "+t+"_owner_position ON "+t+"(owner,position)");
    if(t.equals("messages")||t.equals("runs")||t.equals("message_revisions")||t.equals("pi_entries"))db.execSQL("CREATE INDEX IF NOT EXISTS "+t+"_session_position ON "+t+"(owner,sessionId,position)");
    if(t.equals("messages"))db.execSQL("CREATE INDEX IF NOT EXISTS messages_status ON messages(owner,status)");
   }
   db.setVersion(3);db.setTransactionSuccessful();
  }finally{db.endTransaction();}call.resolve();
 }catch(Exception e){if(db!=null){db.close();db=null;}call.reject("无法打开本地数据："+e.getMessage());}});}
 @PluginMethod public void dbQuery(PluginCall call){database(call,()->{try{
  String t=table(call);StringBuilder where=new StringBuilder("1=1");List<String> args=new ArrayList<>();
  for(String field:Arrays.asList("id","owner","sessionId","status"))if(call.getString(field)!=null){where.append(" AND "+field+"=?");args.add(call.getString(field));}
  if(call.getString("prefix")!=null){String prefix=call.getString("prefix");where.append(" AND id>=? AND id<?");args.add(prefix);args.add(prefix+"\uffff");}
  if(call.getDouble("before")!=null){where.append(" AND position<?");args.add(String.valueOf(call.getDouble("before").longValue()));}
  JSONArray omit=call.getArray("omit");Set<String> omitted=new HashSet<>();if(omit!=null)for(int i=0;i<omit.length();i++)omitted.add(omit.getString(i));
  String column=!heavyFields(t).isEmpty()&&omitted.containsAll(heavyFields(t))?"summary":"json";
  int limit=call.getInt("limit",Integer.MAX_VALUE);if(limit<1)throw new Exception("查询数量不正确");JSArray rows=new JSArray();
  try(Cursor c=db.query(t,new String[]{"id","owner","position","version","length("+column+")"},where.toString(),args.toArray(new String[0]),null,null,"position "+(call.getBoolean("descending",false)?"DESC":"ASC"),String.valueOf(limit))){
   while(c.moveToNext()){
    String json=readJson(t,c.getString(0),column,c.getLong(4));
    if(omit!=null){JSONObject value=new JSONObject(json);for(String field:omitted)omitField(value,field);json=value.toString();}
    JSObject r=new JSObject();r.put("id",c.getString(0));r.put("owner",c.getString(1));r.put("position",c.getLong(2));r.put("json",json);r.put("version",c.getLong(3));rows.put(r);
   }
  }
  JSObject result=new JSObject();result.put("rows",rows);call.resolve(result);
 }catch(Exception e){call.reject("查询失败："+e.getMessage());}});}
 @PluginMethod public void dbCommit(PluginCall call){database(call,()->{try{
  JSONArray ops=call.getArray("ops");JSONObject guard=call.getObject("guard");String guardId=guard==null?null:guard.getString("id");long expected=guard==null?0:guard.getLong("version");
  db.beginTransaction();try{
   if(guardId!=null){long version=0;try(Cursor c=db.rawQuery("SELECT version FROM novels WHERE id=?",new String[]{guardId})){if(c.moveToFirst())version=c.getLong(0);}if(version!=expected)throw new Exception("数据版本冲突，请重新打开作品");}
   boolean wroteGuard=false;
   for(int i=0;i<ops.length();i++){
    JSONObject op=ops.getJSONObject(i);String t=op.getString("table"),id=op.getString("id");if(!tables.contains(t))throw new Exception("未知数据表");
    if(op.optBoolean("delete")){db.delete(t,"id=?",new String[]{id});continue;}
    String json=op.getString("json");JSONObject parsed=new JSONObject(json);ContentValues values=indexes(t,parsed);
    values.put("id",id);values.put("owner",op.optString("owner",""));values.put("position",op.optLong("position",0));values.put("json",json);values.put("version",t.equals("novels")&&id.equals(guardId)?expected+1:1);
    if(t.equals("documents"))values.put("pathKey",java.text.Normalizer.normalize(parsed.getString("path"),java.text.Normalizer.Form.NFC).toLowerCase(Locale.ROOT));
    if(db.update(t,values,"id=?",new String[]{id})==0)db.insertOrThrow(t,null,values);
    if(t.equals("novels")&&id.equals(guardId))wroteGuard=true;
   }
   if(guardId!=null&&!wroteGuard)db.execSQL("UPDATE novels SET version=version+1 WHERE id=?",new Object[]{guardId});
   db.setTransactionSuccessful();
  }finally{db.endTransaction();}call.resolve();
 }catch(Exception e){call.reject("保存失败："+e.getMessage());}});}
 private synchronized SecretKey key()throws Exception{KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);String alias="imagine.api.v1";if(!ks.containsAlias(alias)){KeyGenerator gen=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");gen.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());gen.generateKey();}return (SecretKey)ks.getKey(alias,null);}
 private JSONObject credential(String id)throws Exception{String raw=getContext().getSharedPreferences("vault",0).getString(id,null);if(raw==null)throw new Exception("请重新填写 API Key");String[] parts=raw.split(":");Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(parts[0],Base64.NO_WRAP)));return new JSONObject(new String(c.doFinal(Base64.decode(parts[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));}
 private String endpoint(JSONObject provider)throws Exception{URL url=new URL(provider.getString("baseUrl"));if(!"https".equals(url.getProtocol())||url.getUserInfo()!=null||url.getQuery()!=null||url.getRef()!=null)throw new Exception("模型地址必须是 HTTPS");String protocol=provider.getString("protocol");if(!protocol.equals("openai")&&!protocol.equals("anthropic"))throw new Exception("协议不支持");String suffix=protocol.equals("anthropic")?"/messages":"/chat/completions";String raw=url.toString().replaceAll("/+$","");return raw.endsWith(suffix)?raw:raw+suffix;}
 private String origin(JSONObject p)throws Exception{URL u=new URL(p.getString("baseUrl"));return u.getProtocol()+"://"+u.getHost()+":"+(u.getPort()<0?443:u.getPort());}
 @PluginMethod public void saveCredential(PluginCall call){network.execute(()->{try{
  JSONObject p=call.getObject("provider");endpoint(p);String id=p.getString("id"),apiKey=call.getString("apiKey","");if(apiKey.isEmpty()){JSONObject old=credential(id);JSONObject prev=old.getJSONObject("provider");if(!origin(p).equals(origin(prev))||!p.getString("protocol").equals(prev.getString("protocol")))throw new Exception("更换服务商或协议后需要重新填写密钥");apiKey=old.getString("key");}if(apiKey.length()>4000)throw new Exception("密钥过长");JSONObject value=new JSONObject();value.put("provider",p);value.put("key",apiKey);Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,key());String encrypted=Base64.encodeToString(c.getIV(),Base64.NO_WRAP)+":"+Base64.encodeToString(c.doFinal(value.toString().getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);if(!getContext().getSharedPreferences("vault",0).edit().putString(id,encrypted).commit())throw new Exception("密钥保存失败");call.resolve();
 }catch(Exception e){call.reject("无法保存模型配置："+e.getMessage());}});}
 @PluginMethod public void deleteCredential(PluginCall call){boolean ok=getContext().getSharedPreferences("vault",0).edit().remove(call.getString("providerId")).commit();if(ok)call.resolve();else call.reject("删除密钥失败");}
 @PluginMethod public void hasCredential(PluginCall call){network.execute(()->{boolean ok;try{credential(call.getString("providerId"));ok=true;}catch(Exception e){ok=false;}JSObject r=new JSObject();r.put("hasKey",ok);call.resolve(r);});}
 private void emit(Request r,String type,JSObject extra){if(r.cancelled)return;extra.put("requestId",r.id);extra.put("attemptId",r.attempt);extra.put("seq",r.seq++);extra.put("type",type);notifyListeners("httpEvent",extra);}
 @PluginMethod public void startRequest(PluginCall call){
  String id=call.getString("requestId"),body=call.getString("body",""),providerId=call.getString("providerId");if(id==null||body==null||body.getBytes(StandardCharsets.UTF_8).length>16000000){call.reject("请求参数或大小不正确");return;}
  Request r=new Request();r.id=id;r.attempt=call.getString("attemptId");if(requests.putIfAbsent(id,r)!=null){call.reject("请求重复");return;}call.resolve();network.execute(()->{try{
   boolean models="models".equals(call.getString("operation"));
   JSONObject p;String apiKey;
   if(models&& !call.getString("apiKey","").trim().isEmpty()){p=call.getObject("provider");apiKey=call.getString("apiKey").trim();if(apiKey.length()>4000)throw new Exception("密钥过长");endpoint(p);}
   else {JSONObject cred=credential(providerId);p=cred.getJSONObject("provider");apiKey=cred.getString("key");if(models&&!endpoint(p).equals(endpoint(call.getObject("provider"))))throw new Exception("服务地址变化，请重新填写密钥");}
   JSONObject expected=call.getObject("provider");
   if(!models&&expected!=null&&(!endpoint(p).equals(endpoint(expected))||!p.getString("protocol").equals(expected.getString("protocol"))))throw new Exception("运行期间模型服务配置已变化，请停止后重新发送");
   String target=endpoint(p);
   if(models){target=target.replaceAll("/(chat/completions|messages)$","/models");String after=call.getString("afterId");if(after!=null&&after.length()>200)throw new Exception("分页参数不正确");if(p.getString("protocol").equals("anthropic"))target+="?limit=1000";if(after!=null)target+=(target.contains("?")?"&":"?")+"after_id="+java.net.URLEncoder.encode(after,"UTF-8");}
   HttpsURLConnection c=(HttpsURLConnection)new URL(target).openConnection();r.connection=c;c.setInstanceFollowRedirects(false);c.setConnectTimeout(30000);c.setReadTimeout(models?15000:900000);c.setRequestMethod(models?"GET":"POST");
   if(p.getString("protocol").equals("anthropic")){c.setRequestProperty("x-api-key",apiKey);c.setRequestProperty("anthropic-version","2023-06-01");}else c.setRequestProperty("Authorization","Bearer "+apiKey);
   if(r.cancelled)return;if(!models){c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");try(OutputStream out=c.getOutputStream()){out.write(body.getBytes(StandardCharsets.UTF_8));}}

   int status=c.getResponseCode();if(status>=300&&status<400)throw new Exception("模型服务重定向已拒绝");JSObject h=new JSObject();h.put("status",status);h.put("contentType",c.getContentType());emit(r,"headers",h);
   if(status>=200&&status<300)try(InputStream in=c.getInputStream()){byte[] bytes=new byte[8192];int n,total=0;while(!r.cancelled&&(n=in.read(bytes))!=-1){total+=n;if(total>(models?2_097_152:20_000_000))throw new Exception("模型响应超过大小限制（20 MB）");if(!r.window.tryAcquire(30,TimeUnit.SECONDS))throw new Exception("流式处理队列超时");if(r.cancelled)break;JSObject data=new JSObject();data.put("data",Base64.encodeToString(bytes,0,n,Base64.NO_WRAP));r.pending.add(r.seq);emit(r,"bytes",data);}}
   emit(r,"end",new JSObject());
  }catch(Exception e){JSObject err=new JSObject();String detail=e.getMessage();if(e instanceof java.net.SocketTimeoutException)detail="模型连接或读取超时，请检查网络后继续";else if(e instanceof java.net.UnknownHostException)detail="无法解析模型服务地址，请检查网络与域名";else if(detail==null||!(detail.startsWith("运行期间")||detail.startsWith("模型响应超过")||detail.startsWith("流式处理队列")||detail.startsWith("模型服务重定向")||detail.startsWith("服务地址变化")))detail="无法完成模型请求，请检查网络、密钥和服务地址";err.put("message",detail);emit(r,"error",err);}finally{if(r.connection!=null)r.connection.disconnect();requests.remove(id);}});
 }
 @PluginMethod public void ackRequest(PluginCall call){Request r=requests.get(call.getString("requestId"));if(r!=null&&r.pending.remove(call.getInt("seq")))r.window.release();call.resolve();}
 private void cancel(Request r){r.cancelled=true;r.window.release(8);if(r.connection!=null)network.execute(()->r.connection.disconnect());}
 @PluginMethod public void cancelRequest(PluginCall call){Request r=requests.get(call.getString("requestId"));if(r!=null)cancel(r);call.resolve();}
 @Override protected void handleOnPause(){for(Request r:requests.values()){JSObject err=new JSObject();err.put("message","应用已切到后台，生成已暂停");err.put("interrupted",true);emit(r,"error",err);cancel(r);}}
 @PluginMethod public void openLink(PluginCall call){try{Uri u=Uri.parse(call.getString("url"));if(!"https".equals(u.getScheme())&&!"http".equals(u.getScheme()))throw new Exception("链接协议不支持");getActivity().startActivity(new Intent(Intent.ACTION_VIEW,u));call.resolve();}catch(Exception e){call.reject("无法打开链接");}}
 @PluginMethod public void pickFile(PluginCall call){Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);intent.setType("*/*");intent.addCategory(Intent.CATEGORY_OPENABLE);startActivityForResult(call,intent,"filePicked");}
 @ActivityCallback private void filePicked(PluginCall call,ActivityResult result){if(call==null)return;if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null){JSObject r=new JSObject();r.put("cancelled",true);call.resolve(r);return;}Uri uri=result.getData().getData();network.execute(()->{try(InputStream in=getContext().getContentResolver().openInputStream(uri);ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] buffer=new byte[65536];int n;while((n=in.read(buffer))!=-1){if(out.size()+n>100000000)throw new Exception("文件超过 100 MB");out.write(buffer,0,n);}JSObject r=new JSObject();r.put("data",Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP));r.put("name",uri.getLastPathSegment());call.resolve(r);}catch(Exception e){call.reject("导入读取失败："+e.getMessage());}});}
}
