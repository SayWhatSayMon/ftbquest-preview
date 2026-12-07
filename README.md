# FTB Quests Preview

A VS Code extension that shows a live preview of **FTB Quests** chapters while you edit the `.snbt` files, so you don't have to start Minecraft after every change.

Click the preview icon in the editor title bar (like the Markdown preview) and the chapter opens next to your text as a quest map.

> Not an official Minecraft product. Not approved by or associated with Mojang, Microsoft or Feed The Beast.

## Features

- **Quest map** with the positions, shapes (circle, square, diamond, hexagon, octagon, …) and sizes from the chapter file.
- **Dependency lines** with arrows. Hovering or selecting a quest highlights its connections.
- **Cross-chapter dependencies** are shown as dashed labels such as `Mining · Find Coal`. Clicking one opens that quest in its chapter.
- **Pan and zoom:** drag to move, mouse wheel to zoom, `F` or double-click on empty space to fit everything.
- **Linked with the editor:** clicking a quest jumps to its lines in the file, and moving the cursor in the editor highlights the quest.
- **Live updates** while you type, including unsaved changes. If the file has a syntax error, the last valid state stays visible together with the error and its line number.
- **Titles from language files:** `lang/en_us.snbt` (flat or split into `lang/en_us/…`) and inline `title` fields are both read. Select another language with the setting `ftbqPreview.locale`; missing entries fall back to `en_us`.
- **Quest links** (`quest_links`) are drawn as dashed nodes.

## How it works

On first use the extension reads all files in `chapters/` and `lang/` of the quest folder and builds an index. The index is kept in memory and in a cache file in VS Code's extension storage. Files are re-read only when their modification time or size changes, so opening a single chapter later takes everything else (titles, quests of other chapters) from the cache. Edits you have not saved overlay the cache without being written to it. The command **FTB Quests: Rebuild index** forces a full rebuild.

The extension needs no runtime dependencies and makes no network requests. It only reads the files of your quest folder.

## Install and run

Requirements: [Visual Studio Code](https://code.visualstudio.com/) 1.85 or newer. [Node.js](https://nodejs.org/) is only needed for packaging.

**Try it from source**

1. Open this folder in VS Code.
2. Press **F5** (launch configuration "Erweiterung starten"). A second window opens with the bundled `sample/` quest book.
3. Open `sample/quests/chapters/getting_started.snbt` and click the preview icon at the top right.
4. To use your own quest book, open `config/ftbquests/quests` of your instance in that window.

**Install permanently**

Download latest release or do:

```
npx @vscode/vsce package
```

Then in VS Code: Extensions view → **…** → **Install from VSIX…** and pick the created `.vsix` file. Only install VSIX files from sources you trust.

## Expected folder layout

The extension looks for the closest parent folder that contains a `chapters/` folder:

```
quests/
├── chapters/        ← one .snbt per chapter (shown in the preview)
├── lang/            ← en_us.snbt or en_us/**.snbt (titles)
└── data.snbt, …
```

## Limitations

- **Icons are placeholders.** Quests show a coloured square with the first letter of the item. Real item textures from the Minecraft and mod JAR files are planned.
- Tested so far only with the small sample quest book. The expected fields are `x`, `y`, `size`, `shape`, `dependencies`, `quest_links`, `icon` and task `item`. Other FTB Quests versions may store things differently; please report differences together with a sample chapter.
- It is a preview, not a replica: fonts, quest descriptions, tasks, rewards, themes and progress states are not shown, and it does not validate all quest data.
- Quests cannot be edited or moved in the preview, only in the text.
- Cross-chapter labels are placed automatically and can still overlap in very dense layouts.

## Roadmap

- Real item icons, read from your own installed Minecraft and mod JAR files.
- Check that item IDs and dependency targets exist, with diagnostics in the Problems panel.
- Show quest details (description, tasks, rewards).
- Chapter overview and group handling.
- Automated tests and a published `.vsix`.

## Project layout

```
extension.js        VS Code integration (command, webview, file watcher)
src/snbt.js         tolerant SNBT parser
src/index.js        index and cache over all chapters and language files
media/preview.*     preview canvas (pan, zoom, drawing)
sample/             small example quest book
```

## Legal notes

- **Trademarks:** Minecraft is a trademark of Mojang AB / Microsoft. FTB Quests and Feed The Beast belong to their respective owners. This project is independent.
- **Game assets:** The extension contains no Minecraft or mod assets. Planned icons will be read from files already installed on your computer and are not distributed with this project. Do not redistribute extracted textures.
- **Quest content** you open with the extension stays yours; nothing is uploaded or sent anywhere.
- **License:** the code of this project is released under the [MIT License](LICENSE). The license covers this project only, not Minecraft, FTB Quests or any mod content you open with it.
- **AI assistance:** This project was built with the help of Claude. Please review the code before relying on it.