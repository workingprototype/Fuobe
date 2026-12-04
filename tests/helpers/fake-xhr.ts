/**
 * An XMLHttpRequest for tests whose answers come from `answer` (as a fetch stub's would): an upload with its progress
 * (postFileWithProgress) goes this way. Stub it with vi.stubGlobal("XMLHttpRequest", fakeXhr(answer)).
 */
export function fakeXhr(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  return class FakeXhr {
    status = 0;
    response: unknown = null;
    responseType = "";
    upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private method = "GET";
    private url = "";
    private headers = new Headers();
    private aborted = false;
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader() {}
    getResponseHeader(name: string) {
      return this.headers.get(name);
    }
    getAllResponseHeaders() {
      return [...this.headers].map(([k, v]) => `${k}: ${v}`).join("\r\n");
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
    send(body: unknown) {
      void (async () => {
        const res = await answer(this.url, { method: this.method, body: body as BodyInit });
        if (this.aborted) return;
        this.status = res.status;
        this.headers = res.headers;
        this.response = await res.json().catch(() => null);
        this.onload?.();
      })();
    }
  };
}
