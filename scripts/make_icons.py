"""스텔라 온에어 앱 아이콘을 만든다.

art/stellive-logo.webp(원형 로고)를 원형으로 잘라, 깊은 미드나잇 남보라
그라데이션 배경 가운데에 넉넉한 여백을 두고 놓는다. iOS apple-touch-icon은
투명 배경을 검게 채우므로 모든 결과물은 불투명 PNG다.

    python3 scripts/make_icons.py

결과: art/apple-touch-icon.png (180), art/icon-192.png, art/icon-512.png
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "art"

BG_TOP = (18, 16, 34)      # #12102 …미드나잇 남색
BG_BOTTOM = (47, 29, 84)   # #2f1d54 남보라
GLOW = (116, 80, 198)      # #7450c6 사이트 포인트 색

LOGO_RATIO = 0.64          # 캔버스 대비 로고 지름 (여백 넉넉히)
RENDER_SCALE = 3           # 작업 해상도 배율


def background(size: int) -> Image.Image:
    """대각선 그라데이션 + 가운데 보랏빛 글로우."""
    small = Image.new("RGB", (64, 64))
    px = small.load()
    for y in range(64):
        for x in range(64):
            t = (x + y) / 126
            px[x, y] = tuple(
                round(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)
            )
    grad = small.resize((size, size), Image.BICUBIC).convert("RGBA")

    glow = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(glow)
    cx = cy = size // 2
    r = size * 0.50
    for i in range(80, 0, -1):
        rr = r * i / 80
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr),
                  fill=int(52 * (1 - i / 80) ** 1.5))
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.05))

    layer = Image.new("RGBA", (size, size), GLOW + (255,))
    layer.putalpha(glow)
    grad.alpha_composite(layer)
    return grad


def circular_logo(diameter: int) -> Image.Image:
    """로고를 매끄러운 원으로 잘라 투명 PNG로 (바깥 흰 네모 제거)."""
    src = Image.open(ART / "stellive-logo.webp").convert("RGB")

    # 원본을 목표 크기로 부드럽게 맞춘 뒤, 해석적으로 만든 원 마스크로 잘라
    # 원본 가장자리의 계단(저해상도 facet)과 흰 네모 테두리를 지운다.
    big = src.resize((diameter, diameter), Image.LANCZOS)

    mask_hi = max(diameter * 4, 512)
    mask = Image.new("L", (mask_hi, mask_hi), 0)
    inset = round(mask_hi * 0.010)          # 흰 테를 확실히 지우는 정도
    ImageDraw.Draw(mask).ellipse(
        (inset, inset, mask_hi - 1 - inset, mask_hi - 1 - inset), fill=255
    )
    mask = mask.resize((diameter, diameter), Image.LANCZOS)

    logo = big.convert("RGBA")
    logo.putalpha(mask)
    return logo


def render(final: int, logo_ratio: float = LOGO_RATIO) -> Image.Image:
    size = final * RENDER_SCALE
    canvas = background(size)

    side = round(size * logo_ratio)
    logo = circular_logo(side)
    xy = ((size - side) // 2, (size - side) // 2)

    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        (xy[0], xy[1] + round(size * 0.010),
         xy[0] + side, xy[1] + side + round(size * 0.010)),
        fill=(6, 4, 16, 70),
    )
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(size * 0.018)))
    canvas.alpha_composite(logo, xy)

    return canvas.convert("RGB").resize((final, final), Image.LANCZOS)


def main() -> None:
    for name, px in [
        ("apple-touch-icon.png", 180),
        ("icon-192.png", 192),
        ("icon-512.png", 512),
        ("favicon-32.png", 32),
    ]:
        img = render(px, 0.80 if px <= 64 else LOGO_RATIO)
        img.save(ART / name, format="PNG", optimize=True)
        print(f"art/{name}  {img.size[0]}x{img.size[1]}  {img.mode}  "
              f"{(ART / name).stat().st_size / 1024:.1f} KB")

    preview = ROOT / "_tmp" / "icon-preview.png"
    preview.parent.mkdir(exist_ok=True)
    render(512).save(preview)
    # 홈 화면에서 보이는 크기 느낌(작은 아이콘)도 확인용으로 남긴다.
    strip = Image.new("RGB", (512 + 260 + 24, 512), (245, 245, 250))
    strip.paste(render(512), (0, 0))
    strip.paste(Image.open(ART / "apple-touch-icon.png"), (536, 0))
    strip.save(ROOT / "_tmp" / "icon-sizes.png")
    print(preview)


if __name__ == "__main__":
    main()
