# Six-month table: every wrong cell, with proof

**In short:** two wrong figures cause everything else. March's Money in is 27 too low, and April's Left over is 90 too low. They push 8 more cells wrong, so 10 cells are wrong in all. Corrected, the half year ends with **5745** in the bank, not 5718. One more figure, June's rent (540), looks like a possible slip, but the table can't settle it.

## The two causes

| # | Cell | It says | Should be | Proof |
|---|---|---|---|---|
| 1 | March, Money in | 1703 | **1730** | Fees 1215 + Bar 365 + Hall hire 150 = 1730. The last two digits are swapped. |
| 2 | April, Left over | 660 | **750** | Money in 1910 - Money out 1160 = 750. Both of those are right: 1190 + 420 + 300 = 1910 and 650 + 450 + 60 = 1160. |

## The eight that only follow

| # | Cell | It says | Should be | Proof | Comes from |
|---|---|---|---|---|---|
| 3 | March, Left over | 433 | **460** | 1730 - 1270 | cause 1 |
| 4 | March, In the bank | 3428 | **3455** | 2995 + 460 | cause 1 |
| 5 | April, In the bank | 4088 | **4205** | 3455 + 750 | causes 1 and 2 (27 + 90 = 117 low) |
| 6 | May, In the bank | 4803 | **4920** | 4205 + 715 | causes 1 and 2 (117 low) |
| 7 | June, In the bank | 5718 | **5745** | 4920 + 825 | cause 1 only (27 low), see below |
| 8 | Half year, Money in | 11028 | **11055** | 1690 + 1690 + 1730 + 1910 + 1945 + 2090; also 7255 + 2400 + 1400 | cause 1 |
| 9 | Half year, Left over | 3788 | **3905** | 555 + 600 + 460 + 750 + 715 + 825; also 11055 - 7150 | causes 1 and 2 |
| 10 | Half year, In the bank | 5718 | **5745** | June's bank figure; also 1840 + 3905 | cause 1 only |

**Why it was hard to find.** June's bank figure doesn't follow from the May figure above it: 4803 + 825 = 5628, not 5718. The gap is exactly 90, April's error. So June's figure already has April right and only carries March's 27. A likely story is that April's Left over was changed later, and the bank column was updated for April and May but not for June. The table shows the 90; the story is a guess.

## What the table can't settle

1. **June's rent, 540.** The other five months say 450, and 540 is 450 with two digits swapped. But June's Money out (1265) and the half-year rent (2790) both agree with 540, so it could be a real rise. Look at the June rent bill. I left 540 as it is. If it should be 450, these change too: June Money out 1175, Left over 915, In the bank 5835; Half year Rent 2700, Money out 7060, Left over 3995, In the bank 5835.
2. **March, which side is wrong.** I took the three March amounts as right and the sum as wrong, because the half-year totals for Fees, Bar and Hall hire all agree with those amounts. If an amount were 27 too high, that amount and its half-year total would both have to be wrong.
3. **The starting 1840, and whether each typed amount matches its receipt.** A table can't show that.

**One look at the bank statement for the end of June helps with all three.** If nothing else is off:
- 5745: the corrected table is right as it stands.
- 5835: June's rent was 450.
- 5718: one of March's three amounts is 27 too high.

Coaches go from 600 to 650 in April and stay there. That is consistent, so not a finding.

## Corrected table (CSV)

```
Month,Fees,Bar,Hall hire,Money in,Coaches,Rent,Kit,Money out,Left over,In the bank
Start,,,,,,,,,,1840
January,1200,340,150,1690,600,450,85,1135,555,2395
February,1180,310,200,1690,600,450,40,1090,600,2995
March,1215,365,150,1730,600,450,220,1270,460,3455
April,1190,420,300,1910,650,450,60,1160,750,4205
May,1240,455,250,1945,650,450,130,1230,715,4920
June,1230,510,350,2090,650,540,75,1265,825,5745
Half year,7255,2400,1400,11055,3750,2790,610,7150,3905,5745
```

## What was checked

Every month's Money in, Money out, Left over and In the bank; every half-year total down its column; and the half-year row across. All the cells not listed above are consistent with the rest. The corrected table was run through the same sums again and all of them come out.
