"""The few statistical functions the platform needs, in NumPy only.

SciPy takes a large share of the engine's start-up time in the browser (download + import) for six
functions; these reimplementations follow the same definitions and are checked against SciPy in the tests.
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import numpy as np


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction of the regularized incomplete beta function (Lentz's method)."""
    tiny, eps = 1e-300, 3e-16
    qab, qap, qam = a + b, a + 1.0, a - 1.0
    c, d = 1.0, 1.0 - qab * x / qap
    d = 1.0 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 300):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        d = 1.0 / (d if abs(d) > tiny else tiny)
        c = 1.0 + aa / c
        c = c if abs(c) > tiny else tiny
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        d = 1.0 / (d if abs(d) > tiny else tiny)
        c = 1.0 + aa / c
        c = c if abs(c) > tiny else tiny
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta I_x(a, b)."""
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    lbeta = math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x)
    if x < (a + 1) / (a + b + 2):
        return math.exp(lbeta) * _betacf(a, b, x) / a
    return 1.0 - math.exp(lbeta) * _betacf(b, a, 1.0 - x) / b


def t_two_sided_p(t: float, df: float) -> float:
    """Two-sided p-value of a Student t statistic."""
    if not np.isfinite(t) or df <= 0:
        return float("nan")
    return betainc(df / 2.0, 0.5, df / (df + t * t))


def percentileofscore(a, score: float, kind: str = "mean") -> float:
    a = np.asarray(a, dtype=float)
    a = a[~np.isnan(a)]
    if not len(a):
        return float("nan")
    left = np.count_nonzero(a < score) / len(a) * 100
    right = np.count_nonzero(a <= score) / len(a) * 100
    if kind == "mean":
        return (left + right) / 2
    if kind == "strict":
        return left
    return right   # "weak"


def _rank(x: np.ndarray) -> np.ndarray:
    """Ranks with ties averaged (1-based), like scipy.stats.rankdata."""
    order = np.argsort(x, kind="mergesort")
    ranks = np.empty(len(x))
    xs = x[order]
    i = 0
    while i < len(x):
        j = i
        while j + 1 < len(x) and xs[j + 1] == xs[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def _pearson(x: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    n = len(x)
    xm, ym = x - x.mean(), y - y.mean()
    den = math.sqrt(float((xm ** 2).sum() * (ym ** 2).sum()))
    if den == 0:
        return float("nan"), float("nan")
    r = max(-1.0, min(1.0, float((xm * ym).sum()) / den))
    if abs(r) == 1.0:
        return r, 0.0
    t = r * math.sqrt((n - 2) / (1 - r * r))
    return r, t_two_sided_p(t, n - 2)


def spearmanr(x, y) -> tuple[float, float]:
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    return _pearson(_rank(x), _rank(y))


def linregress(x, y) -> SimpleNamespace:
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    n = len(x)
    xm, ym = x.mean(), y.mean()
    sxx = float(((x - xm) ** 2).sum())
    sxy = float(((x - xm) * (y - ym)).sum())
    slope = sxy / sxx if sxx else float("nan")
    intercept = ym - slope * xm
    r, p = _pearson(x, y)
    resid = y - (intercept + slope * x)
    stderr = math.sqrt(float((resid ** 2).sum()) / (n - 2) / sxx) if n > 2 and sxx else float("nan")
    return SimpleNamespace(slope=slope, intercept=intercept, rvalue=r, pvalue=p, stderr=stderr)


def ttest_ind_welch(a, b) -> SimpleNamespace:
    """Welch's t-test (unequal variances), two-sided."""
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    va, vb = a.var(ddof=1) / len(a), b.var(ddof=1) / len(b)
    se = math.sqrt(va + vb)
    if se == 0:
        return SimpleNamespace(statistic=float("nan"), pvalue=float("nan"))
    t = (a.mean() - b.mean()) / se
    df = (va + vb) ** 2 / (va ** 2 / (len(a) - 1) + vb ** 2 / (len(b) - 1))
    return SimpleNamespace(statistic=t, pvalue=t_two_sided_p(t, df))


def poisson_pmf(k, mu: float) -> np.ndarray:
    k = np.asarray(k, dtype=float)
    if mu <= 0:
        return (k == 0).astype(float)
    lg = np.array([math.lgamma(v + 1) for v in np.atleast_1d(k)]).reshape(k.shape)
    return np.exp(k * math.log(mu) - mu - lg)
