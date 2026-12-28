# Draws media/gif/f0002.gif + media/img/f0002.jpg (lever squat), which the upstream dataset
# has no animation for. Run from scripts/fork-media/:
#   python3 lever-squat.py && node render.cjs && python3 assemble.py f0002 0
import math, json
# Side view, facing left, after the start/finish pictograms on the machine's own placard.
# Back pad, shoulder pads, plate and counterweight are one rigid carriage turning about the
# top of the rear post, and the torso is strapped to it by the load: so every carriage point
# is written once, relative to the pivot, and only the angle moves. The legs are then solved
# from the hip to the fixed ankle.
TH, SH = 78, 72            # thigh, shin
P = (300, 235)             # pivot, top of the rear post
A = (82, 310)              # ankle on the foot platform
LIFT = math.radians(24)    # carriage travel; leaves the knees just short of locked at the top

def at(x, y, a):  # carriage point -> screen
    return (P[0] + x*math.cos(a) - y*math.sin(a), P[1] + x*math.sin(a) + y*math.cos(a))

def knee(H):
    dx, dy = A[0]-H[0], A[1]-H[1]; d = math.hypot(dx, dy)
    a = (TH**2 - SH**2 + d**2) / (2*d); h = math.sqrt(max(TH**2 - a**2, 0))
    return (H[0] + a*dx/d - h*dy/d, H[1] + a*dy/d + h*dx/d)

def L(p, q, w, c):  return f'<line x1="{p[0]:.1f}" y1="{p[1]:.1f}" x2="{q[0]:.1f}" y2="{q[1]:.1f}" stroke="{c}" stroke-width="{w}" stroke-linecap="round"/>'
def limb(p, q, w): return L(p, q, w+4, '#8f8f8f') + L(p, q, w, '#e9e9e9')
def lerp(p, q, f): return (p[0]+(q[0]-p[0])*f, p[1]+(q[1]-p[1])*f)
def disc(p, r, c, s, w): return f'<circle cx="{p[0]:.1f}" cy="{p[1]:.1f}" r="{r}" fill="{c}" stroke="{s}" stroke-width="{w}"/>'

def strip(p, q, off, f0, f1, w, c):  # a muscle: a stripe along p->q, shifted sideways by off
    dx, dy = q[0]-p[0], q[1]-p[1]; d = math.hypot(dx, dy); nx, ny = dy/d*off, -dx/d*off
    a, b = lerp(p, q, f0), lerp(p, q, f1)
    return L((a[0]+nx, a[1]+ny), (b[0]+nx, b[1]+ny), w, c)

def svg(t):  # t: 0 bottom, 1 top
    c = lambda x, y: at(x, y, LIFT*t)
    H, S = c(-150, 10), c(-152, -78)
    K = knee(H)
    neck, head = c(-156, -100), c(-160, -120)
    elbow, hand = c(-180, -46), c(-184, -92)
    plate, dark, steel = c(-98, 2), '#2f3340', '#5f6470'
    o = ['<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="35 22 336 336"><rect x="0" y="0" width="400" height="400" fill="#fff"/>']
    # fixed frame
    o.append(L((300, 326), (300, 240), 13, steel) + L((190, 282), (300, 282), 8, steel) + L((190, 282), (168, 326), 8, steel))
    o.append(f'<rect x="46" y="324" width="272" height="10" rx="3" fill="{steel}"/>')
    o.append('<path d="M48 320 L112 320 L112 328 L48 328 Z" fill="#b9bcc4" stroke="#6d717c" stroke-width="2"/>')
    # carriage: arm, brace, counterweight, pads
    o.append(L(c(-120, -58), P, 10, '#4a4e5a') + L(c(-118, 14), P, 8, '#4a4e5a') + L(P, c(48, 14), 8, '#4a4e5a'))
    o.append(disc(c(50, 15), 12, '#55596a', dark, 3) + disc(P, 8, steel, dark, 2))
    o.append(L(c(-121, -92), c(-121, 12), 15, dark))
    o.append(L(c(-124, -100), hand, 6, '#4a4e5a'))
    # figure
    far = '#bdbdbd'
    o.append(L(H, K, 24, far) + L(K, A, 18, far))
    toe = (A[0]-24, A[1]+3)
    o.append(limb(S, H, 32))
    o.append(disc(lerp(H, c(-140, 16), .8), 17, '#d99382', '#8f8f8f', 2))          # glutes
    o.append(limb(H, K, 27))
    o.append(strip(H, K, -6, .16, .88, 12, '#c8634d') + strip(H, K, 9, .22, .78, 6, '#d99382'))   # quads, hamstrings
    o.append(limb(K, A, 19) + limb(A, toe, 9))
    o.append(limb(S, neck, 15) + disc(head, 16, '#e9e9e9', '#8f8f8f', 2.5))
    o.append(L(c(-143, -101), c(-122, -96), 14, dark))                              # shoulder pad
    o.append(limb(S, elbow, 14) + limb(elbow, hand, 12))
    o.append(disc(plate, 27, '#55596a', dark, 3) + disc(plate, 6, '#b9bcc4', '#b9bcc4', 0))
    o.append('</svg>')
    return ''.join(o)

# ease in/out, short hold at the top and bottom
ts = [(1-math.cos(math.pi*i/8))/2 for i in range(9)]
ts = ts + [1] + ts[::-1][1:] + [0]
json.dump([svg(t) for t in ts], open('frames.json', 'w'))
print(len(ts))
