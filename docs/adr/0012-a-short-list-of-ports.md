# The Daemon and the extension meet on a short list of ports

They met on one port, 8089. Browser Control MCP and FoxPilot use it too, so a new user who has one of them failed before anything worked. The popup's Daemon port and `QUICKBROWNFOX_PORT` offer a way out, but only to a user who already knows what is wrong.

Now the Daemon takes the first free port of **8089, 14089, 24089**, and the extension looks on each in turn until our Daemon answers. A port the user set turns the list off on that side. `QUICKBROWNFOX_PORT` also takes a list of its own, separated by commas. It is for an extension built with the same setting, as our tests do, since the popup takes one port only.

## Why these ports

- **8089 comes first**, because 0.2.0 knows no other. With 8089 free, a 0.2.0 extension or Daemon still finds the other half.
- **The others** are not registered with IANA, and we found no program that uses them. They are not among the ports of other browser MCP servers that we know of: 3000, 5555, 7483, 7890, 8080, 8765, 9009, 9010, 17375, 18765 and 54319. 18089, the obvious companion, is Monero's.
- **They are below 32768**, where Linux starts to hand out ports for outgoing connections (macOS and Windows start at 49152), and Firefox blocks none of them.
- **Three are enough** for a rival add-on and a second user account on the same computer. Each one more is one more program that hears from the extension, and up to a second more before it reaches the last one.

Changing the list later separates the halves that know the old list from those that know the new one, unless they still share a free port.

## Looking through the list

Firefox opens one WebSocket to an address at a time, whatever the port, so the extension goes through the list one by one. A port where nothing listens usually fails at once. A program gets 1 second to take the connection, 1 to answer hello, and one that claims to be our Daemon 1 more to prove it. Looks start at most 5 seconds apart, as before (later only if strangers hold up one look for longer than that), so a Daemon on the last port is found about as fast as one on the first. A program that welcomes an unpaired extension and then hangs up comes last in the next look, so it can't hide the others.

The port was also what kept a second Daemon from starting. With a list, two Apps that open at once would each get one. So a starting Daemon now takes a lock in its home folder, chooses its port and records itself before the next one may go on. The next one finds it and exits.

## What each port learns, and what an impostor can do

Any program can listen on a port of the list, also one that can't read the user's files: another user's, or a sandboxed one. Before, such a program on 8089 kept the Daemon from starting. Now the Daemon starts on the next port, and both answer. So the list must not make the extension trust more than it did.

**Each port the extension tries learns** that a Firefox with QuickBrownFox runs here, the profile's random id, the extension's internal address and whether it is paired. An impostor that knows the id gets nothing for it (ADR 0009).

**A paired extension** settles only for a program that proves itself. It asks over the signed link which port the Daemon is on, and the signed answer has to name the port it dialled:

- A program without the Pairing key can't sign. The extension leaves it and goes on.
- A program that passes messages on to the Daemon gives the Daemon's port, not its own. Until the answer is right, the extension answers no call, and the Daemon doesn't give such a connection the link. So the program in between reads no page and can't keep the real extension out.
- A 0.2.0 Daemon signs that it doesn't know the question. That counts on the first port only, as it is never on another one of the list.
- A program that says this profile is not paired is used only if no port has a Daemon that can prove itself. While it is, the extension looks on the other ports every 5 seconds, and moves once it finds the real one.

So after a restart the Daemon may be on another port, and the extension finds it without pairing anew.

**An unpaired extension** has no key to ask with, and the code goes to whoever answered. Whoever gets it could pair in Firefox's place, or pair the extension with itself. But a code exists only while its Daemon runs, so an impostor is never the only one to answer then. When the user presses Pair, the extension first greets the other ports, and gives each up to 5 seconds to take the connection. If anything else answers as a Daemon does, it sends the code to nobody. The popup names the ports and asks for the one the App names, and the App's messages name the Daemon's own. The same happens, rightly, when two users of one computer each have a Daemon.

**What is left.** An impostor can still get in the way: by taking every port, or by making the user choose one. If it could keep the Daemon from answering for the seconds that the extension waits, at the moment the user presses Pair, it would get the code. The same is true when the App sets `QUICKBROWNFOX_PORT` to a port off the list and the popup doesn't have it: the Daemon is then not among those the extension greets. On a port the user saved in the popup there is no other port to compare with, so an unpaired extension trusts the greeting there. A paired one asks for the proof there too. There it also takes a Daemon that doesn't know the question, since a 0.2.0 one may have been set to that port. A program running as the user can read the Pairing key from the home folder anyway, which [SECURITY.md](../../SECURITY.md) leaves out of scope.

## What the other program notices

To find out who is on a port, the extension has to connect to it. Browser Control MCP takes every connection for its own extension's:

- It crashes on a message without a `payload`, as a 0.2.0 extension sends it. Our hello now has an empty one.
- It keeps only the newest connection, and its own extension doesn't notice that it lost the link. So once ours has looked on 8089, Browser Control MCP reaches its extension again only after its server has restarted. This was already so with one port, and the list doesn't solve it. The extension looks only while it isn't connected to a paired Daemon.

Not connecting at all needs a way to tell the programs apart first. A new Daemon could show itself in its answer to a plain HTTP request, but a 0.2.0 Daemon answers that just as Browser Control MCP does.

## Considered options

- **Move the default to a less used port.** Rejected: an updated half and one that isn't updated yet could never meet.
- **Keep 8089** and rely on the port setting. Rejected: a new user still fails first.
- **Have the Daemon tell the extension its port** through native messaging. It would need no list, but also an installer that registers the native program with Firefox.
- **Send the code to every port that answers.** It would spare the user the choice, and give an impostor the code.
- **Prove the code without sending it** (a password-authenticated key exchange). It would solve the unpaired case fully, but a 0.2.0 Daemon doesn't speak it, so the plain code would have to stay accepted.
