# V2 cinematic correction: reference decisions

2026-09-04 UTC. Private implementation notes; not for Poly.

## Brushwork and cut geometry

The owner's supplied `brand/inspiration/additional-source/2026-09-02_180707.png` was visually inspected: parallel gray circuit traces, angled jogs, small circular endpoints, and solid segmented slashes. `2026-09-02_181704.png` supplies restrained white/gray technical decoration and black/white boundary treatment. The new code-native `DetailBrushes` uses these specific elements, with no downloaded brush art or generated backgrounds. The small button reference `2026-09-02_180156.png` was also inspected.

External examples researched: [Tech Brush Set V2](https://www.deviantart.com/nickmeister/art/Tech-Brush-Set-V2-7157541), [Z-design Tech brushes set v2](https://www.deviantart.com/z-design/art/Z-design-Tech-brushes-set-v2-20701749), [Adobe HUD motion examples](https://stock.adobe.com/search?k=sci+fi+hud), and [HUD layering walkthrough](https://pixflow.net/blog/how-to-add-futuristic-hud-elements-to-your-sci-fi-footag/). The owner's actual cutouts—not unviewed external footage—were the visual authority. No full reel was watched or copied.

CreedHQPublic1/styles.css:276 was read directly. Its six-vertex, two-opposite-corner polygon is used for V2 frames with a 20–42px cut, no yellow perimeter, and no glow. Original iteration 7's scrim/shutter CSS informed complete black coverage and an artwork-opacity fade. Both masks share one full-frame coordinate system so their complementary seams overlap rather than leak.

## Native expression extraction

Apple documents full-resolution foreground-instance masks in [Lift subjects from images in your app](https://developer.apple.com/videos/play/wwdc2023/10176/) and [VNGenerateForegroundInstanceMaskRequest](https://developer.apple.com/documentation/vision/vngenerateforegroundinstancemaskrequest). The existing project Vision workflow and available source-PSD metadata were checked before choosing original-sheet crops.

The pilot was expression 04, which includes detached exclamation marks. Native Vision preserved the robot but omitted the detached ink, so the mask was corrected before the remaining 20 crops. Full black/white review caught a missing white mouth interior in expression 02; a border-connected alpha-hole test restored enclosed original pixels. Only partial-alpha edge pixels are unmatted against the original white background. No character pixels were generated or redrawn. All opaque output pixels match the original crops exactly.

All 21 PNGs retain the source crop resolution (228/229 × 225), with real alpha; they are not artificially claimed to be higher-resolution artwork. `docs/EXPRESSION_CUTOUTS.json` records original hash, crops, output hashes, alpha statistics, and visual acceptance. Extraction inputs and masks remain in ignored private `work/revision6/`; validation composites and browser captures remain in ignored `outputs/`.
