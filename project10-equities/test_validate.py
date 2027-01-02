import unittest
from datetime import date,timedelta
from validate import target,run,SYMBOLS
class TestResearch(unittest.TestCase):
    def test_prior_close_only(self):
        bars={s:[(100+i,100+i) for i in range(250)] for s in SYMBOLS}
        expected=target(bars,220,"regime_long_short")
        self.assertEqual(expected,(.20,)*4)
        for s in SYMBOLS: bars[s][220]=(1,1)
        self.assertEqual(target(bars,220,"regime_long_short"),expected)
    def test_bear_and_cash(self):
        bars={s:[(500-i,500-i) for i in range(250)] for s in SYMBOLS}
        self.assertEqual(target(bars,220,"regime_long_short"),(-.10,)*4)
        self.assertEqual(target(bars,220,"regime_long_cash"),(0.,)*4)
    def test_flat_and_warmup(self):
        bars={s:[(100,100)]*250 for s in SYMBOLS}
        self.assertEqual(target(bars,220,"regime_long_short"),(0.,)*4)
        self.assertEqual(target(bars,190,"regime_long_short"),(0.,)*4)
    def test_transaction_cost(self):
        dates=[date(2020,1,1)+timedelta(days=i) for i in range(230)]
        bars={s:[(100,100)]*230 for s in SYMBOLS}
        a=run(dates,bars,str(dates[200]),str(dates[-1]),"spy_buy_hold",6,.02)
        self.assertAlmostEqual(a["total_return"],-.0012)
        self.assertEqual(a["order_count"],2)
    def test_short_borrow(self):
        dates=[date(2020,1,1)+timedelta(days=i) for i in range(230)]
        bars={s:[(500-i,500-i) for i in range(230)] for s in SYMBOLS}
        a=run(dates,bars,str(dates[200]),str(dates[-1]),"regime_long_short",6,.02)
        b=run(dates,bars,str(dates[200]),str(dates[-1]),"regime_long_short",6,.05)
        self.assertGreater(a["total_return"],b["total_return"])
        self.assertGreater(b["borrow_cost"],a["borrow_cost"])
if __name__=="__main__": unittest.main()
