import { Searchlight } from '@/components/iterations/searchlight';
import { HistoricalArchive } from '@/components/revision-four/historical-archive';

export default function HistoricalThreePage() {
  return <HistoricalArchive current={3}><Searchlight /></HistoricalArchive>;
}
