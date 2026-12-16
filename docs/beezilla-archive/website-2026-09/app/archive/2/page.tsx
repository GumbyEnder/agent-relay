import { HexArchive } from '@/components/iterations/hex-archive';
import { HistoricalArchive } from '@/components/revision-four/historical-archive';

export default function HistoricalTwoPage() {
  return <HistoricalArchive current={2}><HexArchive /></HistoricalArchive>;
}
