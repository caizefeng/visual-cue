"""Figure for the Visual Link demo paper: synthetic data, not measurements.

    python make_figure.py   # writes figures/cycling.png (needs numpy, matplotlib)

The figure has the kind of flaws one would mark up in the demo: the legend in
(a) covers the curves, and (b) uses different colours from (a).
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

rng = np.random.default_rng(7)
cycles = np.arange(1, 501)
# name: (fade time constant in cycles, settled Coulombic efficiency in %)
cells = {
    "Baseline": (1050, 99.90),
    "+ 10% FEC": (2900, 99.97),
    "+ 2% VC": (1900, 99.95),
}

plt.rcParams.update({"font.size": 8, "axes.linewidth": 0.8, "lines.linewidth": 1.4})
fig, (a, b, c) = plt.subplots(1, 3, figsize=(7.2, 2.45), gridspec_kw={"width_ratios": [1.25, 1.25, 0.9]})

for (name, (tau, _)), col in zip(cells.items(), ["tab:blue", "tab:orange", "tab:green"]):
    a.plot(cycles, 100 * np.exp(-cycles / tau) + rng.normal(0, 0.25, cycles.size), color=col, label=name)
a.set(xlabel="Cycle", ylabel="Capacity retention (%)", xlim=(0, 500), ylim=(55, 102))
a.legend(loc="upper right", fontsize=8, framealpha=1)

for (name, (_, ce)), col in zip(cells.items(), ["tab:purple", "tab:brown", "tab:olive"]):
    eff = ce - (ce - 98.9) * np.exp(-cycles / 18) + rng.normal(0, 0.008, cycles.size)
    b.plot(cycles, eff, color=col, label=name, lw=1.0)
b.set(xlabel="Cycle", ylabel="Coulombic efficiency (%)", xlim=(0, 500), ylim=(99.5, 100.02))

kept = [100 * np.exp(-500 / tau) for tau, _ in cells.values()]
bars = c.bar(range(3), kept, color="0.6", width=0.6)
c.bar_label(bars, labels=[f"{k:.0f}%" for k in kept], padding=2, fontsize=8)
c.set_xticks(range(3), ["Base", "FEC", "VC"])
c.set(ylabel="Capacity after 500 cycles (%)", ylim=(0, 100))

for ax, label in zip((a, b, c), "abc"):
    ax.text(-0.2, 1.04, f"({label})", transform=ax.transAxes, fontweight="bold", fontsize=9)

fig.tight_layout(w_pad=1.2)
out = Path(__file__).with_name("figures") / "cycling.png"
out.parent.mkdir(exist_ok=True)
fig.savefig(out, dpi=250)
print(out)
