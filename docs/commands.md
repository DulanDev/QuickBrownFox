# Commands

The `browser` tool takes these command lines. `help <command>` shows the same, in the tool itself.

## Tabs and navigation

| Command | What it does |
| --- | --- |
| `goto <url>` | Open a URL in the session's agent tab and wait for it to load |
| `back`, `forward`, `reload` | Move in the current tab's history, or load the page again |
| `tab list`, `tab select <id>`, `tab close [<id>]` | List the tabs, choose the one later commands use, or close an agent tab |

## Read

| Command | What it does |
| --- | --- |
| `snapshot [<target>] [-i] [--depth <n>]` | Outline the page's accessible elements, or one element's part of the page, with a Ref (such as `e12`) on each element you can act on |
| `find "<text>"` | List the visible elements whose name or text contains the text, with their Refs |
| `get url\|title\|text` | Read the current tab's URL, title or visible text. A long text comes in parts: the note under each part gives the command for the next, such as `get text --offset 20000` |
| `get markdown [<target>]` | Read the page's main part, or one element, as Markdown: headings, lists, links, tables, quotes and code. A page that marks no main part is read whole, and the first line says so. `--offset <n>` reads on |
| `get links [<target>]` | List the links the page or one element shows, with their text and URLs. `--offset <n>` skips the first links |
| `get text\|value <target>`, `get count <target>` | Read one element's text or a field's value, or count the elements a target matches |
| `wait <ms>`, `wait <target>`, `wait --text "<text>"` | Wait a time, or until an element or some text shows |
| `screenshot [<target>] [--full]` | Take an image of the visible part of the tab, one element or the whole page |
| `console [--errors] [--clear]` | Show an agent tab's console messages and uncaught errors |
| `requests [<id>] [--body]` | List the requests the tab made, or show one with its headers and response body. `--failed`, `--type`, `--method` and `--url` filter the list |

## Interact

These work only in the session's own agent tabs, under your Interact consent for the site. They fail at once while you have interaction turned off, and on [Read-only sites](safety.md).

| Command | What it does |
| --- | --- |
| `click <target>`, `dblclick <target>`, `hover <target>` | Click, double-click or move the pointer onto an element |
| `fill <target> "<text>" [--submit]` | Replace a field's text, and optionally submit its form |
| `type <target> "<text>"` | Type into a field key by key, for autocompletes and keyboard widgets |
| `press [<target>] <key>` | Press a key, with or without modifiers |
| `select <target> <option>...` | Choose options in a `<select>`, by value or label |
| `check <target>`, `uncheck <target>` | Set a checkbox or switch, or check a radio button |
| `scroll down\|up [<pixels>]`, `scroll <target>` | Scroll the page, or bring an element into view |
| `drag <source> <target>` | Drag one element onto another |
| `dialog accept ["<text>"]`, `dialog dismiss` | Set the answer for the next alert, confirm or prompt |
| `upload <target> <path>...` | Attach files to a file input, from [folders you allow](configuration.md#allow-uploads) |
| `download <url\|target>` | Download a file from its URL or by clicking its link, and report where Firefox saved it |
| `eval "<script>"` | Run a script in the page and show its result. Off until you turn it on in the popup |

## Help

| Command | What it does |
| --- | --- |
| `status` | Check that the extension is connected, and show its version and the Daemon's |
| `help [<command>]` | List the commands, or show how to use one |

One call can hold several commands, one per line. They run in order, and the call stops at the first error.

A `<target>` names an element by its Ref from a snapshot (`e12`), by locator (`getByRole('button', {name: 'Go'})`, `getByLabel('Email')`, `getByText('Sign in')`, `getByPlaceholder('Search')`), or by CSS selector. A target that matches several elements fails and lists them with their Refs. `help targets` has the details.

Actions use synthetic events, because Firefox gives extensions no way to send trusted ones. A page that insists on trusted input may ignore them.
