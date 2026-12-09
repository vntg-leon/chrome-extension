/**
 * 페이지(MAIN world)에서 실행되는 작은 훅. content script(격리된 world)는 페이지 JS 가 하는
 * 아래 동작을 DOM 변이로 볼 수 없어서, 일어날 때 DOM 이벤트로 알려 준다.
 * - CSSStyleSheet.insertRule 등: CSS-in-JS(emotion, styled-components)가 <style> 내용을 바꾸지 않고 규칙을 넣는다
 * - adoptedStyleSheets 대입: 웹 컴포넌트(Lit 등)가 생성자 스타일시트를 붙인다
 * - attachShadow: shadow root 가 생긴다
 * 이벤트에는 데이터를 싣지 않는다 (world 사이에 객체가 넘어가지 않으므로 대상 노드로 알린다).
 */
(() => {
  const FLAG = '__duskHooked';
  const w = window as unknown as Record<string, unknown>;
  if (w[FLAG]) return;
  Object.defineProperty(w, FLAG, { value: true });

  const fire = (target: EventTarget, type: string) =>
    target.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true }));

  // 같은 시트에 규칙을 수백 개 넣어도 이벤트는 마이크로태스크당 한 번
  const pending = new Set<CSSStyleSheet>();
  let queued = false;
  const flush = () => {
    queued = false;
    let constructed = false;
    for (const sheet of pending) {
      const node = sheet.ownerNode;
      if (node?.isConnected) fire(node, 'dusk:cssom');
      else if (!node) constructed = true;
    }
    pending.clear();
    if (constructed) fire(document, 'dusk:cssom');
  };
  const notify = (sheet: CSSStyleSheet) => {
    pending.add(sheet);
    if (!queued) {
      queued = true;
      queueMicrotask(flush);
    }
  };

  const proto = CSSStyleSheet.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ['insertRule', 'deleteRule', 'addRule', 'removeRule', 'replaceSync']) {
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = function (this: CSSStyleSheet, ...args: unknown[]) {
      const result = original.apply(this, args);
      notify(this);
      return result;
    };
  }
  const replace = proto.replace as (this: CSSStyleSheet, text: string) => Promise<CSSStyleSheet>;
  if (typeof replace === 'function') {
    proto.replace = function (this: CSSStyleSheet, text: unknown) {
      return replace.call(this, text as string).then((sheet) => {
        notify(this);
        return sheet;
      });
    } as (typeof proto)['replace'];
  }

  for (const P of [Document.prototype, ShadowRoot.prototype]) {
    const desc = Object.getOwnPropertyDescriptor(P, 'adoptedStyleSheets');
    if (!desc?.set || !desc.get) continue;
    Object.defineProperty(P, 'adoptedStyleSheets', {
      ...desc,
      set(this: Document | ShadowRoot, value: CSSStyleSheet[]) {
        desc.set!.call(this, value);
        fire(this, 'dusk:adopted');
      },
    });
  }

  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit) {
    const root = attachShadow.call(this, init);
    // 붙은 뒤(문서에 연결된 뒤)에 알린다. 아직 문서 밖이면 삽입 감시가 찾는다
    queueMicrotask(() => {
      if (this.isConnected && init.mode === 'open') fire(this, 'dusk:shadow');
    });
    return root;
  };
})();
