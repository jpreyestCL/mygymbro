# Joins the frames render.cjs wrote into the GIF and the still, then cleans up.
#   python3 assemble.py <exercise id> [frame used as the still, 9 = the top]
import glob, os, sys
from PIL import Image
id, still = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 9
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'media')
files = sorted(glob.glob('f*.png'))
fs = [Image.open(f).convert('RGB') for f in files][:-1]   # last frame repeats the first
d = [90] * len(fs); d[9] = 500; d[0] = 400                 # pause at the top and the bottom
pal = [f.quantize(colors=48, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for f in fs]
pal[0].save(os.path.join(out, 'gif', id + '.gif'), save_all=True, append_images=pal[1:], duration=d, loop=0, optimize=True, disposal=1)
fs[still].save(os.path.join(out, 'img', id + '.jpg'), quality=88)
for f in files + ['frames.json']: os.remove(f)
