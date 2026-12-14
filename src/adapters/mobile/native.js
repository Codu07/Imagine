import { registerPlugin, Capacitor } from "@capacitor/core";
export const Native = registerPlugin("ImagineNative");
export const isNative = Capacitor.isNativePlatform();
export const driver = {
  open: () => Native.dbOpen(),
  query: async (options) =>
    (await Native.dbQuery(options)).rows.map((r) => ({
      ...r,
      value: JSON.parse(r.json),
    })),
  commit: ({ ops, ...rest }) =>
    Native.dbCommit({
      ...rest,
      ops: ops.map(({ value, ...r }) => ({
        ...r,
        json: value === undefined ? "" : JSON.stringify(value),
      })),
    }),
};
export const transport = {
  fetchFor: (provider, attemptId, apiKey = "") => async (_url, options) => {
    if (options.method === "GET" && Capacitor.getPlatform() !== "android") throw new Error("模型列表目前仅在 Android 开放，请手动填写模型 ID");
    const requestId = crypto.randomUUID();
    let listener,
      streamController,
      resolveHeaders,
      rejectHeaders,
      closed = false,
      seq = 0,
      aborted = false;
    const response = new Promise((resolve, reject) => {
      resolveHeaders = resolve;
      rejectHeaders = reject;
    });
    const cleanup = () => {
      options.signal?.removeEventListener("abort", abort);
      listener?.remove();
    };
    const fail = (error) => {
      if (closed) return;
      closed = true;
      rejectHeaders(error);
      streamController?.error(error);
      cleanup();
    };
    const abort = () => {
      aborted = true;
      void Native.cancelRequest({ requestId });
      fail(new DOMException("请求已停止", "AbortError"));
    };
    const stream = new ReadableStream({
      start(c) {
        streamController = c;
      },
      cancel() {
        void Native.cancelRequest({ requestId });
        closed = true;
        cleanup();
      },
    });
    listener = await Native.addListener("httpEvent", (e) => {
      if (e.requestId !== requestId || e.attemptId !== attemptId || closed)
        return;
      if (e.seq !== seq++) {
        void Native.cancelRequest({ requestId });
        fail(new Error("网络流事件顺序错误"));
        return;
      }
      if (e.type === "headers")
        resolveHeaders(
          new Response(stream, {
            status: e.status,
            headers: { "content-type": e.contentType || "text/event-stream" },
          }),
        );
      else if (e.type === "bytes") {
        try {
          const bytes = Uint8Array.from(atob(e.data), (c) => c.charCodeAt(0));
          if ((streamController.desiredSize ?? 0) < -128) {
            void Native.cancelRequest({ requestId });
            fail(new Error("流式处理队列超限"));
            return;
          }
          streamController.enqueue(bytes);
          void Native.ackRequest({ requestId, seq: e.seq });
        } catch (err) {
          fail(err);
        }
      } else if (e.type === "end") {
        closed = true;
        streamController.close();
        cleanup();
      } else if (e.type === "error")
        fail(
          Object.assign(new Error(e.message || "网络请求失败"), {
            interrupted: !!e.interrupted,
          }),
        );
    });
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) {
      abort();
      return response;
    }
    Native.startRequest({
      requestId,
      attemptId,
      providerId: provider.id,
      provider,
      body: options.body || "",
      ...(options.method === "GET" ? { operation: "models", provider, apiKey, afterId: new URL(_url).searchParams.get("after_id") } : {}),
    })
      .then(() => {
        if (aborted) void Native.cancelRequest({ requestId });
      })
      .catch(fail);
    return response;
  },
};
