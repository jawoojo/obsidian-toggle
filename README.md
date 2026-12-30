# Obsidian Toggle Plugin

A premium, **Notion-style toggle plugin** for Obsidian. 
The `|>` syntax is automatically rendered as a **clickable triangle icon (▶)**, allowing you to fold and unfold content with a single click.

---

## Why Toggle?

If you've ever missed **Notion's effortless toggles** in Obsidian, you've probably felt the friction of the usual workarounds:

- **Callouts (`> [!note]-`)** force you to prefix *every single line* with `>` — making copy-pasting, editing, and nesting painful.
- **HTML (`<details>`)** is verbose, clutters your Markdown, and breaks smooth Live Preview editing.
- **Headings (`#`)** hijack your document outline and can't stop folding where you want.

**Toggle** fixes all of that with just two characters: type `|>` and it instantly expands into a clean, native-feeling collapsible block — **no `>` prefixes, no HTML clutter, no outline pollution.**

| Feature | Callouts (`> [!note]-`) | HTML `<details>` | **Toggle (`\|>`)** |
| :--- | :---: | :---: | :---: |
| Write & paste normal Markdown inside (no `>` prefix) | ❌ | ⚠️ | ✅ |
| Drag-select & copy clean text without `>` clutter | ❌ | ⚠️ | ✅ |
| Effortless deep nesting (up to 8 shaded levels) | ⚠️ Painful | ❌ | ✅ |
| Collapsible code blocks (` ```python> `) | ❌ | ❌ | ✅ |
| Keyboard-friendly (`Space` to fold/unfold) | ❌ | ❌ | ✅ |
| Live Preview, Reading Mode & Hover/Embed Previews | ✅ | ⚠️ | ✅ |

**Future-proof & non-destructive:** Worried about lock-in? Even if this plugin is ever disabled or you open your notes in another Markdown editor, your content is never modified or broken — it remains 100% clean, readable Markdown simply wrapped between `|>` and `<|`.

> **Author's Note:** I originally built this plugin for my own vault and have been using it every single day for over a year. Because it never alters the text inside—allowing you to drag, copy, and paste freely without `>` prefixes getting in the way—it turned out to be genuinely indispensable. I truly recommend giving it a try!

---

### Preview

### 1. Expanded
![Toggle Expanded](https://raw.githubusercontent.com/jawoojo/obsidian-toggle/main/image/unfolded.png)

### 2. Folded
![Toggle Folded](https://raw.githubusercontent.com/jawoojo/obsidian-toggle/main/image/folded.png)

## Features

- **Notion-Style Toggles**: Use `|>` and `<|` to create toggle blocks.
- **Scoped Folding**: Headers placed *inside* a toggle will fold content only within that toggle block. This keeps your document clean without breaking the global outline hierarchy.
- **Code Block Toggles**: Use ` ```> ` syntax to make code blocks collapsible.
- **Copy**: Hover over the title line to reveal a "Copy" button for quick sharing.
- **Native Integration**: Built on top of Obsidian's core folding engine, ensuring native performance and compatibility.

## Usage

### Basic Toggle
```
|> Title
Content...
<|
```

### Header Toggle
You can use a standard Markdown header as the title of your toggle. 
It functions exactly like a normal toggle but applies the header's styling (font size, weight, etc.) to the title line.
```
|> # My Styled Header
This content is folded inside the toggle.
The header creates a visual section but remains part of the toggle logic.
<|
```

### Code Block Toggle
Add a `>` after the opening code fence to create a collapsible code block.

````text
```> 
// or 
```python>
````
*(Ends with ```` ``` ```` as usual)*

---

## Support
If you find this plugin helpful, consider buying me a coffee!

<a href="https://www.buymeacoffee.com/jawoojo" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 40px !important;width: 145px !important;" ></a>

## License

MIT
