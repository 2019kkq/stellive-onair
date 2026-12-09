"""스텔라 온에어 앱 아이콘을 만든다.

원본은 흰 배경 위에 보랏빛 원형 엠블럼과 연한 산호색 'ON AIR' 글씨를 얹은
1024x1024 디자인(art/app-icon-source.png)이다. iOS apple-touch-icon은 투명
배경을 검게 채우므로 모든 결과물은 불투명 RGB PNG로 저장한다.

    python3 scripts/make_icons.py

결과: art/apple-touch-icon.png (180), art/icon-192.png, art/icon-512.png,
      art/favicon-32.png
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "art"

SOURCE = ART / "app-icon-source.png"

# 180/192/512는 원본 구도를 그대로 줄인다(홈 화면·스플래시에서 글씨까지 보이게).
FULL = [
    ("apple-touch-icon.png", 180),
    ("icon-192.png", 192),
    ("icon-512.png", 512),
]

# 32px 탭 아이콘은 원본 전체를 줄이면 'ON AIR' 글씨가 붉은 얼룩으로 뭉개지므로,
# 엠블럼만 여백을 두고 잘라 쓴다.
FAVICON = ("favicon-32.png", 32)
EMBLEM_BOX = (182, 75, 842, 735)   # 660 정사각, 엠블럼(230,119)-(794,691) 둘레


def render(px: int, box: tuple[int, int, int, int] | None = None) -> Image.Image:
    src = Image.open(SOURCE).convert("RGB")
    if box:
        src = src.crop(box)
    return src.resize((px, px), Image.LANCZOS)


def main() -> None:
    src = Image.open(SOURCE)
    if src.mode != "RGB" or src.size != (1024, 1024):
        raise SystemExit(f"{SOURCE.name}: 1024x1024 RGB여야 합니다 (지금 {src.size} {src.mode})")

    for name, px in FULL:
        render(px).save(ART / name, format="PNG", optimize=True)
        print(f"art/{name}  {px}x{px}  RGB  {(ART / name).stat().st_size / 1024:.1f} KB")

    name, px = FAVICON
    render(px, EMBLEM_BOX).save(ART / name, format="PNG", optimize=True)
    print(f"art/{name}  {px}x{px}  RGB  {(ART / name).stat().st_size / 1024:.1f} KB")

    # 확인용 미리보기 (커밋 대상 아님)
    preview = ROOT / "_tmp" / "icon-preview.png"
    preview.parent.mkdir(exist_ok=True)
    strip = Image.new("RGB", (512 + 200 + 40 + 32 + 40, 512), (245, 245, 250))
    strip.paste(render(512), (0, 0))
    strip.paste(Image.open(ART / "apple-touch-icon.png"), (532, 0))
    strip.paste(Image.open(ART / "favicon-32.png").resize((160, 160), Image.NEAREST), (752, 0))
    strip.paste(Image.open(ART / "favicon-32.png"), (752, 180))
    strip.save(preview)
    print(preview)


if __name__ == "__main__":
    main()
