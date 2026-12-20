# Leftover agent tab groups are forgotten when Firefox restarts

The popup lists the agent tab groups that ended Sessions left open, with Close. Closing a tab can lose the user's work, so Close touches only tabs that agents opened, in groups the extension made and no live Session owns. Tabs the user put in such a group are moved out and stay open.

The extension knows which those are only in memory. After Firefox or the extension restarts, it lists no group from before. Firefox may bring those groups back with their tabs, and they stay open until the user closes them in the tab strip. The same holds for adopting a group, as before.

A lost link to the Daemon is a smaller case of the same. The Session may live on in the Daemon, and the extension can't tell, so the group is not listed until the Daemon says that its Session ended, or a new Session of the App adopts it and ends. After a Daemon that was killed, such a group stays unlisted.

## Why not remember them

- **The group could be known again.** Firefox keeps a group's id when it restores the session: the number an extension sees is made from it. This is how Firefox works today, not something its documentation promises.
- **The tabs could not.** A restored tab gets a new id, so the extension can't tell the tabs agents opened from those the user put there. Close would have to guess.

## Considered options

- **Mark each tab with `sessions.setTabValue`.** Firefox keeps the mark across a restart, so this would work. It needs the `sessions` permission, which Firefox shows as "Access recently closed tabs": at install, in the store, and in a prompt to every user who updates. Rejected for now: that is a lot to ask for a list that is only a convenience. If leftover groups after a restart turn out to bother people, this is the way.
- **List restored groups, and close every tab in them.** Rejected: it could close the user's own tabs.
- **Remember the tabs by URL.** Rejected: it would save browsing data, and the user may have opened the same page.
- **Go by the group's title.** Rejected: the user may have made a group with the same title.
