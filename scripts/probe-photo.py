"""Bounded real-photo solver probe. Original files are read-only."""
from pathlib import Path
from PIL import Image, ImageOps
import subprocess, time, uuid, sys, struct

base = Path(__file__).resolve().parents[1]
root = base / '.runtime/ansvr/cygwin_ansvr'
folder = base / '.tools' / ('probe-' + uuid.uuid4().hex[:8])
folder.mkdir(parents=True)
photo = Path(sys.argv[1])
start = time.monotonic()
with Image.open(photo) as im:
    im = ImageOps.exif_transpose(im).convert('L')
    im.thumbnail((1600, 1600))
    w, h = im.size
    cards = ['SIMPLE  =                    T','BITPIX  =                    8','NAXIS   =                    2',f'NAXIS1  = {w:>20}',f'NAXIS2  = {h:>20}','END']
    data=im.tobytes()
    (folder/'input.fits').write_bytes(''.join(c.ljust(80) for c in cards).ljust(2880).encode()+data+b'\0'*(-len(data)%2880))
print(folder, w, h, flush=True)
script='''export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin
out=$(/usr/bin/cygpath -u "$1")
indexes=$(/usr/bin/cygpath -u "$2")
cd "$out" || exit $?
printf 'add_path %s\n' "$indexes" > backend.cfg
for n in 4119 4118 4117 4116 4115 4114 4113 4112 4111; do printf 'index index-%s.fits\n' "$n" >> backend.cfg; done
exec image2xy.exe -O -p 5 -o stars.raw.fits input.fits
'''
def run(script, logname, *args, timeout=50):
    with (folder/logname).open('wb') as log:
        p=subprocess.Popen([str(root/'bin/bash.exe'),'-c',script,'probe',str(folder),str(base/'.runtime/indexes'),*map(str,args)],stdout=log,stderr=subprocess.STDOUT,cwd=root)
        try: return p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            subprocess.run(['taskkill','/PID',str(p.pid),'/T','/F'],capture_output=True)
            raise
run(script,'extract.log')
raw=(folder/'stars.raw.fits').read_bytes()
header=bytearray(raw[:5760]);n=int(raw[2880:].decode('ascii',errors='ignore').split('NAXIS2  =')[1][:21])
rows=[raw[5760+i*16:5776+i*16] for i in range(n)]
rows=[r for r in rows if 12<struct.unpack('>ffff',r)[0]<w-12 and 12<struct.unpack('>ffff',r)[1]<h*.85]
rows.sort(key=lambda r:-struct.unpack('>ffff',r)[2])
bins={};selected=[]
for r in rows:
    x,y,flux,bg=struct.unpack('>ffff',r);key=(int(x/w*8),int(y/h*6))
    if bins.get(key,0)<8:
        bins[key]=bins.get(key,0)+1;selected.append(r)
selected=selected[:300]
for i in range(2880,5760,80):
    if header[i:i+8]==b'NAXIS2  ':header[i:i+80]=f'NAXIS2  = {len(selected):>20}'.ljust(80).encode()
payload=b''.join(selected)
(folder/'stars.xy.fits').write_bytes(header+payload+b'\0'*(-len(payload)%2880))
print('stars',n,'selected',len(selected),'extraction seconds',time.monotonic()-start,flush=True)
solve='''export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin
out=$(/usr/bin/cygpath -u "$1")
cd "$out" || exit $?
exec solve-field.exe --overwrite --no-plots --no-fits2fits --no-remove-lines --uniformize 0 --sort-column FLUX --cpulimit 40 --scale-units degwidth --scale-low 15 --scale-high 100 --width "$3" --height "$4" --no-tweak --no-verify-uniformize --depth 20,40,80,160,300 --dir . --out solved --backend-config backend.cfg stars.xy.fits
'''
code=run(solve,'solve.log',w,h)
print('exit',code,'solved',(folder/'solved.wcs').exists(),'seconds',time.monotonic()-start,flush=True)
print((folder/'solve.log').read_text(errors='replace')[-4500:],flush=True)
