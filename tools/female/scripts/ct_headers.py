"""Read Visible Human Female CT header text files into one table."""
import re, sys, json, pathlib
KEYS = {'Exam number for this image': 'exam', 'Series number for this image': 'series',
        'Image Number': 'image', 'Image pixel size - X': 'px', 'Image location': 'loc',
        'Center R coord of plane image': 'cr', 'Center A coord of plane image': 'ca',
        'Display Field of view - X (mm)': 'fov', 'Table Heigth': 'table'}
def parse(path):
    row = {'file': path.stem}
    for line in path.read_text(errors='replace').splitlines():
        m = re.match(r'\s*(.+?)\.{2,}\s*:\s*(\S+)', line)
        if m and m.group(1).strip() in KEYS and KEYS[m.group(1).strip()] not in row:
            row[KEYS[m.group(1).strip()]] = float(m.group(2))
    return row
if __name__ == '__main__':
    d = pathlib.Path(sys.argv[1])
    rows = [parse(p) for p in sorted(d.glob('*.txt'))]
    json.dump(rows, sys.stdout)
