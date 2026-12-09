## Fonts

The application serves the font files of Excalidraw 0.18.1 from its own origin, plus the
interface font of its stylesheet. Each family below is embedded under the licence named here;
the name and the upstream project are the ones the family is published under. The font
family `Xiaolai` (Chinese glyph subsets) is **not** embedded: no licence could be established
for it, so Chinese text falls back to the fonts of the system. The font family `Liberation Sans`
(Excalidraw's "Normal" text) is **not** embedded either: the version Excalidraw 0.18.1 ships is
a 1.x release distributed under the GNU General Public License version 2 with a font exception,
not under the SIL Open Font License, so "Normal" text falls back to the fonts of the system.

| Family | Used for | Licence | Upstream |
|---|---|---|---|
| Assistant | interface text | SIL Open Font License 1.1 | https://github.com/hafontia-zz/Assistant |
| Cascadia Code | "Code" text | SIL Open Font License 1.1 | https://github.com/microsoft/cascadia-code |
| Comic Shanns | "Comic" text | MIT License | https://github.com/shannpersand/comic-shanns |
| Excalifont | hand-drawn text (default) | SIL Open Font License 1.1 (recorded in the source of Excalidraw v0.18.1) | https://github.com/excalidraw/excalidraw |
| Lilita One | "Lilita One" text | SIL Open Font License 1.1 | https://github.com/googlefonts/LilitaOne |
| Nunito | "Nunito" text | SIL Open Font License 1.1 | https://github.com/googlefonts/nunito |
| Virgil | legacy hand-drawn text | SIL Open Font License 1.1 | https://github.com/excalidraw/virgil |

The SIL Open Font License 1.1 allows using, embedding and redistributing the font files, bundled
with software, provided the files keep their names and the licence travels with them. The
`Comic Shanns` font is distributed under the MIT License of its upstream project. The copyright
line and the full licence text of each family are in `app/FONT-LICENSE-TEXTS.md`, and are
copied into the `THIRD_PARTY_LICENSES.md` file that each build writes next to the page.
