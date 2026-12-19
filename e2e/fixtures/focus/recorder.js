/**
 * Records the focus and change events the elements of a document or shadow
 * root get, in order, one line each: `blur first>second @body` is a blur of
 * #first whose relatedTarget is #second, while the body is the active element.
 * The top page's #log shows them, the frames' too.
 */
const nameOf = (element) => (element === null ? "none" : element.id || element.localName);

function record(root) {
  for (const type of ["focus", "focusin", "blur", "focusout", "change"]) {
    root.addEventListener(
      type,
      (event) => {
        // Firefox also tells the document itself that its tab came to the front. And
        // what happens inside a shadow root is recorded there, not at its host.
        if (event.target === document || event.target.shadowRoot) return;
        const to = type === "change" ? "" : `>${nameOf(event.relatedTarget)}`;
        window.top.document.getElementById("log").textContent += `${type} ${nameOf(event.target)}${to} @${nameOf(document.activeElement)}\n`;
      },
      true,
    );
  }
}
