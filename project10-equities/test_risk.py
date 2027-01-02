import unittest, math
from datetime import date,timedelta
from risk import RiskPolicy,RiskState,size_targets,execution_gate
from protected_backtest import trailing_vol, run_protected
from validate import SYMBOLS
class TestRisk(unittest.TestCase):
    def test_daily_loss_and_next_session_reset(self):
        p=RiskPolicy()
        s=RiskState(100)
        d=date(2026,1,5)
        self.assertEqual(s.observe(d,100,100,p),"ok")
        self.assertEqual(s.observe(d,99,100,p),"daily_loss")
        self.assertTrue(s.pending_flatten)
        s.record_flatten()
        self.assertEqual(s.observe(d,99.5,100,p),"daily_loss")
        s.record_flatten()
        self.assertEqual(s.observe(d+timedelta(days=1),99.5,99.5,p),"ok")
    def test_close_trigger_blocks_next_session(self):
        p=RiskPolicy();s=RiskState(100);d=date(2026,1,5)
        s.observe(d,100,100,p);s.observe(d,98.9,100,p)
        self.assertEqual(s.observe(d+timedelta(days=1),99,98.9,p),"daily_loss")
        s.record_flatten()
        self.assertEqual(s.observe(d+timedelta(days=2),99,99,p),"ok")
    def test_flat_confirmation_clears_pending_but_not_halt(self):
        p=RiskPolicy();s=RiskState(100);d=date(2026,1,5)
        s.observe(d,100,100,p);s.observe(d,99,100,p)
        s.record_flatten()
        s.observe(d,99,100,p)
        s.record_flatten()
        self.assertTrue(s.daily_halt)
        self.assertFalse(s.pending_flatten)
        self.assertEqual(s.observe(d+timedelta(days=1),99,99,p),"ok")
    def test_drawdown_latched_even_after_recovery(self):
        p=RiskPolicy();s=RiskState(100);d=date(2026,1,5)
        s.observe(d,110,100,p)
        self.assertEqual(s.observe(d,104.5,100,p),"drawdown")
        s.record_flatten()
        self.assertEqual(s.observe(d+timedelta(days=1),111,104.5,p),"drawdown")
    def test_caps_and_volatility(self):
        p=RiskPolicy()
        a=size_targets((.2,)*4,(.005,)*4,p)
        b=size_targets((.2,)*4,(.02,)*4,p)
        self.assertAlmostEqual(sum(a),.6)
        self.assertAlmostEqual(sum(b),.4)
        self.assertTrue(all(x<=.15 for x in a))
        self.assertAlmostEqual(sum(size_targets((-.1,)*4,(.005,)*4,p)),-.3)
    def test_invalid_vol_fails_closed(self):
        self.assertEqual(size_targets((.2,.2),(0,float("nan")),RiskPolicy()),(0.,0.))
    def test_gate_fail_closed(self):
        errs=execution_gate(paper=False,market_open=False,completed_data=False,reconciled=False,
                            coordinator_ready=False,sleeve_budget=None,strategy_validated=False)
        self.assertEqual(len(errs),7)
        self.assertEqual(execution_gate(paper=True,market_open=True,completed_data=True,reconciled=True,
                                        coordinator_ready=True,sleeve_budget=1000,strategy_validated=True),())
    def test_no_partial_bar_volatility(self):
        series=[(100+i,100+i) for i in range(250)]
        a=trailing_vol(series,220);series[220]=(999,1)
        self.assertEqual(a,trailing_vol(series,220))
    def test_synthetic_shock_latches(self):
        dates=[date(2020,1,1)+timedelta(days=i) for i in range(230)]
        bars={s:[(100+i*.4,100+i*.4*(1+.003*(-1)**i)) for i in range(230)] for s in SYMBOLS}
        for s in SYMBOLS: bars[s][205]=(bars[s][205][0],bars[s][205][1]*.8)
        result=run_protected(dates,bars,str(dates[200]),str(dates[-1]),"regime_long_short",6,.02)
        self.assertTrue(result["drawdown_latched"])
        self.assertGreater(result["halted_open_sessions"],0)
        self.assertGreater(result["risk_flatten_events"],0)
if __name__=="__main__": unittest.main()
