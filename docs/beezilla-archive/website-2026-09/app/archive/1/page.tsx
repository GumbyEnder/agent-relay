import { SignalFilter } from '@/components/iterations/signal-filter';
import { HistoricalArchive } from '@/components/revision-four/historical-archive';

export default function HistoricalOnePage() {
  return <HistoricalArchive current={1}><SignalFilter /></HistoricalArchive>;
}
