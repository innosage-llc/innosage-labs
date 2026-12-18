"""Two small, original looping instrumental beds, synthesized entirely offline."""
from array import array
from functools import lru_cache
from math import exp, pi, sin, sqrt, tanh
import random
import sys
import wave

RATE = 24000
BARS = 8


def compose(style, path):
    """Render a circular phrase. Wrap the note tails to avoid seams on long selections."""
    calm = style == 'memory'
    bar = 4 if calm else 2
    size = bar * BARS * RATE
    left = array('f', [0]) * size
    right = array('f', [0]) * size
    rng = random.Random(93)

    @lru_cache(maxsize=80)
    def sample(voice, key):
        f = 440 * 2 ** ((key - 69) / 12)
        duration = {'keys': 3.35, 'warm': 5, 'pluck': .7, 'bass': .39, 'kick': .42,
                    'clap': .16, 'hat': .11, 'stick': .13}[voice]
        out = array('f')
        low = 0.
        for i in range(round(RATE * duration)):
            t = i / RATE
            u = 2 * pi * t * f
            if voice == 'keys':
                v = (.68*sin(u) + .13*sin(1.00185*u) + .23*sin(1.997*u+.19) + .13*sin(2.003*u)
                     + (.085*sin(3.002*u+.2) + .03*sin(4.01*u) + .026*sin(5.016*u))*exp(-1.9*t))
                v *= exp(-t*(.92+.00073*f)) * (1-exp(-t*130)) * (1+.12*exp(-12*t))
            elif voice == 'warm':
                v = (sin(u+.35*sin(3*t))+.39*sin(1.004*u)+.28*sin(1.995*u))
                v *= min(1,t/.83)*min(1,(duration-t)/1.9)*.46
            elif voice == 'pluck':
                v = (sin(u+.45*exp(-13*t)*sin(3*u))+.27*sin(2*u)*exp(-7*t)
                     + .28*sin(u*3.996)*exp(-14*t)+.12*sin(6*u)*exp(-20*t))
                v *= exp(-6.7*t)*(1-exp(-t*730))
            elif voice == 'bass':
                v = tanh(1.55*sin(u+.15*sin(2*u))+.22*sin(2*u))*exp(-1.85*t)*min(1,t*95)
            elif voice == 'kick':
                v = sin(2*pi*(51*t+2.88*(1-exp(-39*t))))*exp(-9.4*t)*min(1,t*500)
            elif voice == 'stick':
                v = (sin(1100*t*2*pi)+.2*sin(3880*t*2*pi))*exp(-t*58)
            else:
                high = rng.uniform(-1,1) - low
                low += high * .65
                if voice == 'clap':
                    v = (high*.3+low*.75+sin(2*pi*185*t)*.31)*exp(-t*21)*(.5+.5*min(1,(t%.011)*120))
                else:
                    v = (high*.37+.04*sin(t*2*pi*6312))*exp(-57*t)
            out.append(v*min(1,(duration-t)*42))
        return out

    def hit(at, voice, key, level, pan=0):
        begin = round(at*RATE)
        l, r = level*sqrt(1-pan), level*sqrt(1+pan)
        for i, v in enumerate(sample(voice, key)):
            j = (begin+i) % size
            left[j] += v*l
            right[j] += v*r

    if calm:
        _memory(hit, rng)
    else:
        _reel(hit, rng)
    sample.cache_clear()
    # Short stereo reflections. Circular reads work even when the player loops.
    data = array('h')
    for i in range(size):
        l = left[i] + .10*right[i-2470] + .07*left[i-9880] + .05*right[i-14032]
        r = right[i] + .11*left[i-1608] + .07*right[i-7010] + .05*left[i-16780]
        data.extend((round(30000*tanh(l)), round(30000*tanh(r))))
    if sys.byteorder != 'little':
        data.byteswap()
    with wave.open(str(path),'wb') as out:
        out.setparams((2,2,RATE,0,'NONE','not compressed'))
        out.writeframes(data.tobytes())


def _memory(hit, rng):
    chords = [(41,48,57,60,64,67),(40,48,55,60,62,67),(38,45,53,57,60,64),(34,41,53,57,60,62),
              (41,48,57,60,64,69),(36,43,52,55,60,62),(34,41,50,53,57,60),(41,48,53,57,60,67)]
    melody = [[(.68,72),(1.48,69),(2.53,67)],[(.2,64),(1.94,62)],[(1.66,65),(2.85,69)],
              [(2.19,72),(2.7,74),(3.53,76)],[(.42,77),(1.69,76),(2.25,72)],
              [(.18,67),(1.43,64),(2.36,67),(3.17,69)],[(.12,72),(1.41,69),(2.41,67),(3.41,62)],
              [(.17,65),(1.08,60)]]
    for j, notes in enumerate(chords):
        t = j*4+.12
        for k, key in enumerate(notes[2:5]):
            hit(t,'warm',key,.042,(-.63,.2,.62)[k])
        for k, q in enumerate([0,1,2,3,4,3,5,4] if j != 7 else [0,1,2,3,4]):
            hit(t+k*.5+rng.uniform(-.018,.018),'keys',notes[q],(.215 if k==0 else .115)*rng.uniform(.89,1.04),rng.uniform(-.4,.4))
        for at, key in melody[j]:
            hit(t+at,'keys',key,.181,.13)


def _reel(hit, rng):
    for j in range(BARS):
        t = j*2
        k = j%4
        bass,x,y,z,u = [(38,62,65,69,72),(34,62,65,69,70),(41,60,65,69,72),(36,60,64,67,74)][k]
        for at in ([0,.75,1,1.75] if j%2==0 else [0,.75,1.25]):
            hit(t+at,'kick',60,.53)
        for at in (.5,1.5):
            hit(t+at,'clap',60,.45,.04)
            hit(t+at+.011,'clap',60,.2,-.29)
        for n in range(8):
            hit(t+n*.25+(n%2)*.009,'hat',60,.21 if n%2 else .085,rng.choice([.42,-.42]))
        for at,key in [(0,bass),(.75,bass+12),(1.5,bass)]:
            hit(t+at,'bass',key,.24,-.02)
        for at in (.25,1.25):
            for i,key in enumerate([x,y,z]):
                hit(t+at+.011*i,'pluck',key,.089,(i-1)*.49)
        if k==3:
            for i in range(4):
                hit(t+1.50+i*.125,'stick',60,.084+i*.021,i*.24-.4)
        phrase = [[(.01,z),(.43,x),(.78,z),(1.25,u)],[(.0,u),(.5,z),(1.25,y)],
                  [(.0,z),(.38,y),(.77,x),(1.51,z)],[(.0,u),(.75,z),(1,x)]][k]
        for at,key in phrase:
            hit(t+at,'pluck',key+12,.166,.18)
            hit(t+at+.245,'pluck',key+12,.032,-.52)
