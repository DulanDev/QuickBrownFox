# Firefox asks for data consent when the user pairs

Mozilla's add-on policies count data handled "outside of the add-on or the local browser" as data transmission, and apply to data sent to a native application too. The extension passes tab URLs and titles (`browsingActivity`) and page content (`websiteContent`) to the Daemon, so the manifest has to say so, although the Daemon is on the user's own computer and nothing goes to us.

The manifest declares `none` as required and both types as optional. Firefox asks for them when the user presses Pair, or Allow sharing later, and the extension refuses every agent call until the user agrees. It asks Firefox on each call, so taking the consent back in `about:addons` works at once.

Pairing doesn't wait for the answer: a paired extension without data consent shares nothing.

## Considered options

- **Declare both as required.** Firefox would list them in the install prompt, with no room to say where the data goes. Rejected: users would take it for tracking, before they know what the extension does.
- **Declare `none` alone.** Many similar extensions do. Rejected: it doesn't match Mozilla's definition, and a reviewer could reject a version over it.
