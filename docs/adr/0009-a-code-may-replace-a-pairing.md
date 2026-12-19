# A Pairing code may replace a Pairing whose profile is away

The Daemon is paired with one Firefox profile at a time, known by an id the extension keeps in its storage. Removing the add-on clears that storage, so a reinstalled one looks like another profile. The Daemon used to refuse it until the user deleted `pairing.json` and restarted the Daemon.

Now, while the paired profile is not connected, another profile may connect, unpaired. If the user types the code from their App into that profile's popup, it replaces the old Pairing. The old key stops working at once, and the old profile's popup says that another one was paired in its place.

This keeps the rule that only the user pairs. The code reaches the user through their App and is typed into the popup, as for a first Pairing, with the same limits on wrong codes. The Daemon can't tell a reinstalled add-on from a second profile whose paired one is just closed, so both the App's message and the popup say that the code replaces the other profile's Pairing.

## What a connection can do before it proves anything

Any program on the computer can connect and claim any profile id, so a claim changes nothing:

- It can't remove or change the Pairing. Only a right code, or an un-pair signed with the key, does.
- It can't displace the paired profile while that one is connected.
- A profile that connects unpaired holds the link only until the paired one returns. The paired one gets the link back once it has signed a message: the Daemon calls it, and it must sign the answer. Until then it displaces nobody, and no agent's call is sent to it.

So an impostor that knows the paired profile's id, but not its key, gets nothing. One that connects as a new profile can keep other unpaired profiles out, and has five guesses at each six-digit code an App asks for. Both were already so before a first Pairing. If it did guess right, it would receive agents' calls in place of Firefox, not control of Firefox, and the user's own popup would say that another profile was paired.

## Considered options

- **Delete `pairing.json` by hand.** It still works, and no longer needs a restart: the Daemon looks at the file again whenever an extension connects. But users shouldn't have to find a file to reinstall an add-on.
- **Let a reinstalled extension back in without a code.** Nothing it can send tells it from an impostor. Rejected.
- **Pair several profiles at once.** It solves this too, but agents' calls would then need to say which profile they mean. Out of scope for now.
