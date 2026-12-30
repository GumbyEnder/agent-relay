#!/usr/bin/env python3
"""BeeZilla's faces with the eyes a little closer together.

The owner, 2026-12-02, looking at BeeZilla's animated face at the top left: "the eyes that go
up and down, they are too far apart. They should be slightly closer together. It should be a
little bit of black gap on each side."

The faces are the owner's 25 see-through expressions (BeeZilla-Blank-and-25-Circle-Safe-
Expressions.zip, 30 Nov 2026: 2048 px each, shown 1024 px wide at x 512, y 704 on the
2048 px blank head). One set is meant for every Zilla, so the change is made to the faces,
not to one GIF: each separate piece left of the middle (an eye with its glow, a tear) moves
right, each piece right of the middle moves left, and a piece across the middle (a mouth, a
bulb) stays where it is. A side piece level with a middle piece is part of a row, not an eye
(the thinking face's three dots), and stays too. Nothing is redrawn; the owner's pixels move.

INWARD is how far, in pixels of the 2048 px face: 84, which is 42 px on the 2048 px head,
4 % of the black screen's width (1040 px) on each side. The neutral face's eyes then leave
about 21 % of the screen black on each side (17.5 % before), the same as the Zilla agent
pictures, and 24 % between them (32 % before).

BeeZilla then animates the moved faces itself, inside its blank head (brand/zilla-icon/README.md).

Run:  python3 -I scripts/zilla-face-eyes.py <face.png or folder> <output folder> [inward]
Needs Pillow. The owner's faces are not in the repository.
"""
import sys, os
from PIL import Image, ImageFilter

INWARD = 84
MASK = 512      # pieces are found on a 512 px copy of the see-through mask (fast, glow included)
GLOW = 3        # alpha above this is part of a piece, so each eye's glow moves with it
SIDE = 0.04     # a piece whose middle is within 4 % of the face's middle is a middle piece


def label(alpha):
    """Separate pieces of the face (4-connected) on the small mask: (labels, [(id, centre x, size, top, bottom)])."""
    small = alpha.resize((MASK, MASK), Image.BOX)
    on = bytearray(1 if v > GLOW else 0 for v in small.getdata())
    labels = [0] * (MASK * MASK)
    found = []
    for start in range(MASK * MASK):
        if not on[start] or labels[start]:
            continue
        pid = len(found) + 1
        stack = [start]
        labels[start] = pid
        xs = 0
        n = 0
        top, bottom = MASK, -1
        while stack:
            j = stack.pop()
            x, y = j % MASK, j // MASK
            xs += x
            n += 1
            top, bottom = min(top, y), max(bottom, y)
            for k in (j + 1 if x + 1 < MASK else -1, j - 1 if x > 0 else -1,
                      j + MASK if y + 1 < MASK else -1, j - MASK if y > 0 else -1):
                if k >= 0 and on[k] and not labels[k]:
                    labels[k] = pid
                    stack.append(k)
        found.append((pid, (xs / n + 0.5) / MASK, n, top, bottom))
    return labels, found


def piece_mask(labels, pid, size):
    """The piece's own pixels at full size, one small pixel wider so the glow's faint edge comes too."""
    m = Image.new("L", (MASK, MASK), 0)
    m.putdata([255 if v == pid else 0 for v in labels])
    m = m.filter(ImageFilter.MaxFilter(3))
    return m.resize(size, Image.NEAREST)


def closer(face, inward=INWARD):
    face = face.convert("RGBA")
    clear = Image.new("RGBA", face.size, (0, 0, 0, 0))
    labels, found = label(face.split()[-1])
    stay = face.copy()
    moved = Image.new("RGBA", face.size, (0, 0, 0, 0))
    shifts = []
    middles = [(t, b) for _, c, n, t, b in found if n >= 4 and abs(c - 0.5) <= SIDE]

    def in_a_row(t, b):
        # level with a middle piece: their middles less than half the shorter one's height apart
        # (the thinking dots); an eye with a tear running down past the mouth is not in a row
        return any(abs((t + b) - (mt + mb)) / 2 <= 0.5 * min(b - t + 1, mb - mt + 1) for mt, mb in middles)

    for pid, centre, n, top, bottom in found:
        if n < 4 or abs(centre - 0.5) <= SIDE or in_a_row(top, bottom):
            continue                                      # a speck, across the middle, or in a row: stays
        dx = inward if centre < 0.5 else -inward
        m = piece_mask(labels, pid, face.size)
        part = Image.composite(face, clear, m)            # lift the piece off …
        stay = Image.composite(clear, stay, m)
        shifted = Image.new("RGBA", face.size, (0, 0, 0, 0))
        shifted.paste(part, (dx, 0))                      # … and set it down closer in
        moved.alpha_composite(shifted)
        shifts.append(dx)
    stay.alpha_composite(moved)
    return stay, shifts


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    src, out = sys.argv[1], sys.argv[2]
    inward = int(sys.argv[3]) if len(sys.argv) > 3 else INWARD
    os.makedirs(out, exist_ok=True)
    if os.path.isdir(src):
        files = [os.path.join(src, f) for f in sorted(os.listdir(src)) if f.lower().endswith(".png")]
    else:
        files = [src]
    for f in files:
        face, shifts = closer(Image.open(f), inward)
        face.save(os.path.join(out, os.path.basename(f)), optimize=True)
        print(os.path.basename(f), " ".join("%+d" % dx for dx in shifts) or "nothing moved")


if __name__ == "__main__":
    main()
