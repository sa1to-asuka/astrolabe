"""Exercise the actual offline engine with the repository's real reference photo."""
from pathlib import Path
from PIL import Image
import subprocess, time, json, uuid, struct
base = Path(__file__).resolve().parents[1]
root = base / '.runtime/ansvr/cygwin_ansvr'
folder = base / ('.tools/solve-' + uuid.uuid4().hex[:8])
folder.mkdir(exist_ok=True)
print('Verification directory:',folder,flush=True)
with Image.open(base/'public/example/sky.jpg') as im:
    im = im.convert('L')
    cards = ['SIMPLE  =                    T', 'BITPIX  =                    8', 'NAXIS   =                    2', f'NAXIS1  = {im.width:>20}', f'NAXIS2  = {im.height:>20}', 'END']
    header = ''.join(c.ljust(80) for c in cards).ljust(2880).encode('ascii')
    pixels = im.transpose(Image.Transpose.FLIP_TOP_BOTTOM).tobytes()
    (folder/'input.fits').write_bytes(header+pixels+b'\0'*((-len(pixels))%2880))
script = '''export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin
export PYTHONPATH=/usr/lib/astrometry/python:/usr/lib/python2.7/site-packages
export LC_ALL=C.UTF-8
input=$(/usr/bin/cygpath -u "$1")
out=$(/usr/bin/cygpath -u "$2")
indexes=$(/usr/bin/cygpath -u "$3")
printf 'add_path %s\\nautoindex\\n' "$indexes" > "$out/backend.cfg"
cd "$out" || exit $?
/usr/lib/astrometry/bin/image2xy.exe -O -p 5 -o stars.raw.fits input.fits || exit $?
exit 0
exec /usr/lib/astrometry/bin/solve-field.exe --overwrite --no-plots --no-fits2fits --no-remove-lines --uniformize 0 --sort-column FLUX --cpulimit 90 --scale-units degwidth --scale-low 8 --scale-high 150 --width 1440 --height 1080 --no-tweak --no-verify-uniformize --depth 20,40,80,160 --dir . --out solved --backend-config backend.cfg stars.xy.fits
'''
start = time.monotonic()
with (folder/'run.log').open('wb') as log:
    process = subprocess.run([str(root/'bin/bash.exe'), '-c', script, 'astrolabe', str(folder/'input.fits'), str(folder), str(base/'.runtime/indexes'), '90'], cwd=root, stdout=log, stderr=subprocess.STDOUT, timeout=110)
raw=(folder/'stars.raw.fits').read_bytes()
rows=[raw[i:i+16] for i in range(5760,len(raw),16)][:int(raw[2880:].decode('ascii',errors='ignore').split('NAXIS2  =')[1][:21])]
rows=[r for r in rows if struct.unpack('>ffff',r)[1] > 1080*.22]
header=bytearray(raw[:5760])
for i in range(2880,5760,80):
 if header[i:i+8]==b'NAXIS2  ':header[i:i+80]=f'NAXIS2  = {len(rows):>20}'.ljust(80).encode()
payload=b''.join(rows)
(folder/'stars.xy.fits').write_bytes(header+payload+b'\0'*((-len(payload))%2880))
print('Filtered stars:',len(rows),flush=True)
script=script[script.index('export PATH'):].replace('exit 0\n','').replace('/usr/lib/astrometry/bin/image2xy.exe -O -p 5 -o stars.raw.fits input.fits || exit $?','true')
with (folder/'run.log').open('wb') as log:
 process=subprocess.run([str(root/'bin/bash.exe'),'-c',script,'astrolabe',str(folder/'input.fits'),str(folder),str(base/'.runtime/indexes'),'90'],cwd=root,stdout=log,stderr=subprocess.STDOUT,timeout=110)
print(json.dumps({'exit':process.returncode,'seconds':time.monotonic()-start,'solved':(folder/'solved.solved').exists(),'wcs':(folder/'solved.wcs').exists()},indent=2),flush=True)
print((folder/'run.log').read_text(errors='replace')[-10000:],flush=True)
