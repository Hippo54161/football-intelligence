"""stats_lite must match SciPy (used only here, as the reference)."""
import numpy as np
import pytest

from app.analytics import stats_lite as sl

scipy_stats = pytest.importorskip("scipy.stats")
rng = np.random.default_rng(7)


def test_percentile_spearman_linregress_ttest_poisson_match_scipy():
    a = rng.normal(size=40)
    for s in (-1.0, 0.0, a[3], 2.5):
        assert sl.percentileofscore(a, s, kind="mean") == pytest.approx(scipy_stats.percentileofscore(a, s, kind="mean"))
    x, y = rng.normal(size=25), rng.normal(size=25)
    y2 = np.round(x * 2 + rng.normal(size=25), 0)   # ties
    for yy in (y, y2):
        r1, p1 = sl.spearmanr(x, yy)
        r2, p2 = scipy_stats.spearmanr(x, yy)
        assert r1 == pytest.approx(r2, abs=1e-12) and p1 == pytest.approx(p2, rel=1e-6, abs=1e-12)
    lr1, lr2 = sl.linregress(np.arange(12), y[:12]), scipy_stats.linregress(np.arange(12), y[:12])
    for k in ("slope", "intercept", "rvalue", "pvalue", "stderr"):
        assert getattr(lr1, k) == pytest.approx(getattr(lr2, k), rel=1e-6, abs=1e-12)
    t1, t2 = sl.ttest_ind_welch(x, y + 0.4), scipy_stats.ttest_ind(x, y + 0.4, equal_var=False)
    assert t1.statistic == pytest.approx(t2.statistic) and t1.pvalue == pytest.approx(t2.pvalue, rel=1e-6)
    k = np.arange(0, 11)
    assert np.allclose(sl.poisson_pmf(k, 1.7), scipy_stats.poisson.pmf(k, 1.7))
