// A tiny stand-in for how React tracks a controlled field, shared by the task pages.
//
// React remembers the last value it saw through the element's own `value` (or
// `checked`) property. On input or change it compares the field's native state
// with that, and only a difference reaches the component's state. Then it
// renders the state back into the field. A value set through the page's own
// property is "seen" already, so it never reaches the state and is undone.
//
// `bind(element, onChange)` wires a field the same way: `onChange` gets the new
// value (a string, or a boolean for a checkbox or radio) only when the field
// really changed, and the returned `set` renders a value back into it.
function bind(element, onChange) {
  const toggle = element.type === "checkbox" || element.type === "radio";
  const property = toggle ? "checked" : "value";
  const proto = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const native = Object.getOwnPropertyDescriptor(proto, property);
  let tracked = native.get.call(element);
  Object.defineProperty(element, property, {
    configurable: true,
    get() { return native.get.call(this); },
    set(value) { tracked = value; native.set.call(this, value); },
  });
  const react = () => {
    const now = native.get.call(element);
    if (now === tracked) return;
    tracked = now;
    onChange(now);
  };
  element.addEventListener(toggle || element instanceof HTMLSelectElement ? "change" : "input", react);
  if (toggle) element.addEventListener("click", react);
  return (value) => { element[property] = value; };
}
