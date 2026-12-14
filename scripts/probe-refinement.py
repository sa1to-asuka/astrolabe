"""Report the conservative refinement decision for recent offline solve jobs."""
from pathlib import Path
import os
import struct
import numpy as np


def header(data, start=0):
    values = {}
    for offset in range(start, len(data), 80):
        card = data[offset:offset + 80].decode("ascii", errors="replace")
        if card.startswith("END"):
            return values, ((offset // 2880) + 1) * 2880
        if card[8:10] == "= ":
            values[card[:8].strip()] = card[10:].split("/")[0].strip().strip("'").strip()
    raise ValueError("missing END")


def basis(x, y, degree):
    columns = [np.ones_like(x)]
    if degree >= 1:
        columns += [x, y]
    if degree >= 2:
        columns += [x * x, x * y, y * y]
    return np.stack(columns, axis=1)


def fit(x, y, delta, weight, degree, ridge):
    terms = basis(x, y, degree)
    normal = np.zeros((6, 6))
    target = np.zeros((6, 2))
    normal[:terms.shape[1], :terms.shape[1]] = terms.T @ (weight[:, None] * terms)
    target[:terms.shape[1]] = terms.T @ (weight[:, None] * delta)
    if degree >= 2:
        for term in range(3, 6):
            normal[term, term] += ridge * len(x) / 25
    else:
        for term in range(3, 6):
            normal[term, term] = 1
    return np.linalg.solve(normal, target)


def capped(coefficients, x, y, degree, solver, output, limit):
    terms = basis(np.asarray(x), np.asarray(y), degree)
    padded = np.zeros((len(terms), 6))
    padded[:, :terms.shape[1]] = terms
    delta = padded @ coefficients
    pixels = np.c_[delta[:, 0] * solver[0], delta[:, 1] * solver[1]]
    magnitude = np.linalg.norm(pixels, axis=1)
    factor = np.minimum(1, limit / np.maximum(magnitude, 1e-12))
    return delta * factor[:, None]


def report(folder):
    data = (folder / "solved.corr").read_bytes()
    table, offset = header(data, 2880)
    rows = np.array([
        struct.unpack(">8d2id2f", data[offset + i * 88:offset + (i + 1) * 88])
        for i in range(int(table["NAXIS2"]))
    ])
    rows = rows[rows[:, 10] >= .95]
    wcs, _ = header((folder / "solved.wcs").read_bytes())
    solver = np.array([float(wcs["IMAGEW"]), float(wcs["IMAGEH"])])
    output = solver * 3.48
    predicted, measured = rows[:, 4:6], rows[:, :2]
    delta = (measured - predicted) / solver
    x = (predicted[:, 0] / solver[0] - .5) * 2
    y = (predicted[:, 1] / solver[1] - .5) * 2
    weight = rows[:, 10]
    before = np.sqrt(np.mean(np.sum(((measured - predicted) * output / solver) ** 2, axis=1)))
    scale = output.mean() / solver.mean()
    limit = max(3, before / scale * 1.5)
    best = (None, np.inf, None)
    for degree, ridge in [(1, 0), (2, 0), (2, .01), (2, .03), (2, .1), (2, .3)]:
        errors = []
        for held in range(len(x)):
            train = np.arange(len(x)) != held
            coefficients = fit(x[train], y[train], delta[train], weight[train], degree, ridge)
            correction = capped(coefficients, [x[held]], [y[held]], degree, solver, output, limit)
            errors.append(np.linalg.norm((delta[held] - correction[0]) * output))
        cross_validation = np.sqrt(np.mean(np.square(errors)))
        if cross_validation < best[1]:
            best = (degree, cross_validation, ridge)
    degree, cross_validation, ridge = best
    coefficients = fit(x, y, delta, weight, degree, ridge)
    correction = capped(coefficients, x, y, degree, solver, output, limit)
    after = np.sqrt(np.mean(np.sum(((delta - correction) * output) ** 2, axis=1)))
    accepted = cross_validation <= before * .78 and before / scale - cross_validation / scale >= .75
    print(
        f"{folder.name}  {len(x):2d} stars  before {before:5.2f}px  "
        f"after {after:5.2f}px  CV {cross_validation:5.2f}px  "
        f"order {degree} ridge {ridge:g}  {'refined' if accepted else 'rejected'}"
    )


jobs = Path(os.environ["LOCALAPPDATA"]) / "org.astrolabe.desktop" / "jobs"
for job in sorted(jobs.iterdir(), key=lambda path: path.stat().st_mtime, reverse=True)[:8]:
    if (job / "solved.corr").is_file() and (job / "solved.wcs").is_file():
        report(job)
