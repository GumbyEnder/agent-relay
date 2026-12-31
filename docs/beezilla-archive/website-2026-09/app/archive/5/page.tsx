import { DeadReckoning } from '@/components/iterations/dead-reckoning';
import { HistoricalArchive } from '@/components/revision-four/historical-archive';

export default function HistoricalFivePage() {
  return <HistoricalArchive current={5}><DeadReckoning /></HistoricalArchive>;
}
