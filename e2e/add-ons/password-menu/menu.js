/**
 * A password manager's in-page menu, as such add-ons make it: an element of
 * the add-on's own over the login form, with the saved accounts in it. The
 * page's query says how it is built: `?menu=closed` or `open` (a shadow root),
 * `plain` (no shadow root) or `frame` (an iframe of the add-on's own page).
 * Pressing an account fills the user name, so a test can see that it was pressed.
 */
const kind = new URLSearchParams(location.search).get("menu");
const field = document.querySelector("#user");

if (kind !== null && field !== null) {
  const host = document.createElement("div");
  host.id = "vault-menu";
  // Over the "Sign in" button, as a menu that drops down from a field covers what is below it.
  host.style.cssText = "position: absolute; left: 0; top: 200px; width: 400px; height: 120px; background: #ffd; z-index: 2147483647";
  const menu = document.createElement("div");
  if (kind === "frame") {
    const frame = document.createElement("iframe");
    frame.title = "Vault";
    frame.src = browser.runtime.getURL("menu.html");
    frame.style.cssText = "width: 100%; height: 100%; border: 0";
    menu.append(frame);
    menu.style.height = "100%";
  } else {
    const heading = document.createElement("p");
    heading.textContent = "Saved for this site";
    const account = document.createElement("button");
    account.textContent = "Fill vault-user@example.com";
    account.addEventListener("click", () => {
      field.value = "vault-user@example.com";
    });
    menu.append(heading, account);
  }
  if (kind === "closed" || kind === "open") host.attachShadow({ mode: kind }).append(menu);
  else host.append(menu);
  document.body.append(host);
}
