import { LongProof } from '@/components/iterations/long-proof';
import { HistoricalArchive } from '@/components/revision-four/historical-archive';

export default function HistoricalFourPage() {
  return <HistoricalArchive current={4}><LongProof /></HistoricalArchive>;
}
