# Recorder glyph masters

The [shared SVG directory](../../public/icons/glyphs) contains the 24-pixel Material Symbols Outlined sources from Google [revision 10ecc147](https://github.com/google/material-design-icons/tree/10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7/symbols/web), licensed Apache 2.0. See [the implementation issue](https://github.com/innosage-llc/innosage-labs/issues/197) for the Penpot boards and platform targets.

Android uses the matching Expo VectorDrawable assets and a local projection of the pinned Share SVG. Its vertical offset is included in the path because Expo UI's Compose XML renderer skips group transforms. iOS builds use 22-point template image sets generated at prebuild. Web uses the same SVG art at 20 CSS pixels. Carbon tokens provide control tint. The launcher is maintained in its own assets.
