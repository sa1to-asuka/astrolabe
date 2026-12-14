"""Materialize Cygwin archive links so the runtime does not need NTFS link attributes."""
from pathlib import Path
import shutil

def materialize(root: Path):
    links = []
    for path in root.rglob('*'):
        if not path.is_file() or path.stat().st_size > 4096:
            continue
        data = path.read_bytes()
        if not data.startswith(b'!<symlink>'):
            continue
        raw = data[10:]
        target = raw.decode('utf-16').rstrip('\0') if raw.startswith(b'\xff\xfe') else raw.rstrip(b'\0').decode('utf-8')
        if target.startswith('/usr/'):
            source = root / target[5:]
        elif target.startswith('/'):
            source = root / target.lstrip('/')
        else:
            source = path.parent / target
        source = source.resolve()
        if not source.is_relative_to(root.resolve()):
            raise RuntimeError('Archive link escapes runtime: ' + str(path))
        links.append((path, source))
    for _ in range(8):
        remaining = []
        for path, source in links:
            if source.is_file() and not source.read_bytes()[:10].startswith(b'!<symlink>'):
                shutil.copyfile(source, path)
            else:
                remaining.append((path, source))
        links = remaining
        if not links:
            break
    # Python tools infer their module directory from argv[0]. Copied symlinks
    # need a small launcher preserving the original module location.
    util = root / 'lib/astrometry/python/astrometry/util'
    for path in (root / 'lib/astrometry/bin').glob('*.py'):
        source = util / path.name
        if source.is_file():
            path.write_text('#!/bin/sh\nexec /usr/bin/python2.7.exe /usr/lib/astrometry/python/astrometry/util/' + path.name + ' "$@"\n', encoding='utf-8', newline='\n')
    return links

if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1] / '.runtime/ansvr/cygwin_ansvr'
    pending = materialize(root)
    print('Runtime links resolved; unavailable optional links:', len(pending))
