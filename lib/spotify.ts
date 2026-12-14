import { SpotifyHistoryItem, StatsData, RacingFrame } from './types';
import { format } from 'date-fns';

// Spotify が「再生」として数える基準。これより短い再生はスキップとして扱う。
// 集計のすべての判定（再生回数、スキップ率、一度だけ聴いたアーティスト）でこの値を使う。
export const SKIP_THRESHOLD_MS = 30000;

// 拡張ストリーミング履歴（Streaming_History_Audio_*.json）かどうかを、各項目の形で確かめる。
// アカウントデータ（StreamingHistory_music_*.json など）は項目名が違うため、ここで弾く。
export function isExtendedStreamingHistory(data: unknown): data is SpotifyHistoryItem[] {
  if (!Array.isArray(data) || data.length === 0) return false;
  return data.every((item) => {
    if (typeof item !== 'object' || item === null) return false;
    const r = item as Record<string, unknown>;
    return typeof r.ts === 'string' && typeof r.ms_played === 'number' && 'master_metadata_track_name' in r;
  });
}

export function processSpotifyData(data: SpotifyHistoryItem[]): StatsData {
  // Sort data chronologically to accurately track "first time" discoveries
  const sortedData = [...data].sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());

  let totalMsPlayed: number = 0;
  
  const artistMap: Record<string, { msPlayed: number; count: number }> = {};
  const trackMap: Record<string, { name: string; artist: string; msPlayed: number; count: number; uri: string | null }> = {};
  const monthMap: Record<string, number> = {};
  const platformMap: Record<string, number> = {};

  const timeOfDayMap: Record<string, number> = { Morning: 0, Afternoon: 0, Evening: 0, Night: 0 };
  const skipMap: Record<string, { name: string; artist: string; plays: number; skips: number; uri: string | null }> = {};
  
  const uniqueArtists = new Set<string>();
  const uniqueTracks = new Set<string>();
  let totalPlays = 0;
  const discoveryMap: Record<string, string[]> = {};
  
  const artistRacingHistory: RacingFrame[] = [];
  const trackRacingHistory: RacingFrame[] = [];
  let currentMonthForRacing = "";

  const artistRacingHistoryHourly: RacingFrame[] = [];
  const trackRacingHistoryHourly: RacingFrame[] = [];
  let currentHourForRacing = "";

  const captureRacingSnapshot = (period: string, isHourly: boolean) => {
    const topArtists = Object.entries(artistMap)
      .map(([name, stats]) => ({ id: name, name, value: stats.count }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 20);
    const topTracks = Object.values(trackMap)
      .map(t => ({ id: `${t.name}-${t.artist}`, name: t.name, subtitle: t.artist, value: t.count }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 20);
    
    if (isHourly) {
      if (topArtists.length > 0 && topArtists[0].value > 0) artistRacingHistoryHourly.push({ date: period, data: topArtists });
      if (topTracks.length > 0 && topTracks[0].value > 0) trackRacingHistoryHourly.push({ date: period, data: topTracks });
    } else {
      if (topArtists.length > 0 && topArtists[0].value > 0) artistRacingHistory.push({ date: period, data: topArtists });
      if (topTracks.length > 0 && topTracks[0].value > 0) trackRacingHistory.push({ date: period, data: topTracks });
    }
  };

  sortedData.forEach((item) => {
    const isPodcast = item.episode_name !== null || item.audiobook_title !== null;
    const isSong = item.master_metadata_track_name !== null && item.master_metadata_album_artist_name !== null;
    
    let dayKey = "";
    let hourKey = "";
    try {
      if (item.ts) {
        const d = new Date(item.ts);
        dayKey = format(d, "yyyy-MM-dd");
        hourKey = format(d, "yyyy-MM-dd HH");
      }
    } catch {}

    const isSkipped = item.skipped || item.ms_played < SKIP_THRESHOLD_MS;

    // Daily snapshots
    if (dayKey && currentMonthForRacing && dayKey !== currentMonthForRacing) {
      captureRacingSnapshot(currentMonthForRacing, false);
    }
    if (dayKey && !currentMonthForRacing && !isSkipped) currentMonthForRacing = dayKey;
    if (dayKey && currentMonthForRacing && dayKey !== currentMonthForRacing) currentMonthForRacing = dayKey;

    // Hourly snapshots
    if (hourKey && currentHourForRacing && hourKey !== currentHourForRacing) {
      captureRacingSnapshot(currentHourForRacing, true);
    }
    if (hourKey && !currentHourForRacing && !isSkipped) currentHourForRacing = hourKey;
    if (hourKey && currentHourForRacing && hourKey !== currentHourForRacing) currentHourForRacing = hourKey;

    totalMsPlayed += item.ms_played;

    if (isSong && !isPodcast) {
      const artist = item.master_metadata_album_artist_name!;
      const track = item.master_metadata_track_name!;
      const trackKey = `${artist} - ${track}`;

      uniqueTracks.add(trackKey);

      // Discovery tracking (First time we see this artist!)
      if (!uniqueArtists.has(artist)) {
        uniqueArtists.add(artist);
        try {
          if (item.ts) {
            const date = new Date(item.ts);
            const monthKey = format(date, 'yyyy-MM');
            if (!discoveryMap[monthKey]) discoveryMap[monthKey] = [];
            discoveryMap[monthKey].push(artist);
          }
        } catch { }
      }

      // Skip metrics
      if (!skipMap[trackKey]) {
        skipMap[trackKey] = { name: track, artist: artist, plays: 0, skips: 0, uri: item.spotify_track_uri };
      }
      skipMap[trackKey].plays += 1;
      if (item.skipped || item.ms_played < SKIP_THRESHOLD_MS) {
        skipMap[trackKey].skips += 1;
      }

      // Aggregate Artist
      if (!artistMap[artist]) {
        artistMap[artist] = { msPlayed: 0, count: 0 };
      }
      
      // Aggregate Track
      if (!trackMap[trackKey]) {
        trackMap[trackKey] = { name: track, artist: artist, msPlayed: 0, count: 0, uri: item.spotify_track_uri };
      }

      // Meaningful play
      if (!isSkipped) {
        artistMap[artist].msPlayed += item.ms_played;
        artistMap[artist].count += 1;

        trackMap[trackKey].msPlayed += item.ms_played;
        trackMap[trackKey].count += 1;
        
        totalPlays += 1;
      }
    }

    try {
      if (item.ts) {
        const date = new Date(item.ts);
        const monthKey = format(date, 'yyyy-MM');
        if (!monthMap[monthKey]) {
          monthMap[monthKey] = 0;
        }
        monthMap[monthKey] += item.ms_played;

        const hour = date.getHours();
        let period = "Night";
        if (hour >= 6 && hour < 12) period = "Morning";
        else if (hour >= 12 && hour < 17) period = "Afternoon";
        else if (hour >= 17 && hour < 22) period = "Evening";
        
        timeOfDayMap[period] += item.ms_played;
      }
    } catch { /* ignore invalid dates */ }

    // Platform usage
    let platform = item.platform || "Unknown";
    if (platform.toLowerCase().includes('windows')) platform = 'Windows';
    else if (platform.toLowerCase().includes('ios') || platform.toLowerCase().includes('iphone')) platform = 'iOS';
    else if (platform.toLowerCase().includes('android')) platform = 'Android';
    else if (platform.toLowerCase().includes('mac')) platform = 'Mac';
    else if (platform.toLowerCase().includes('web')) platform = 'Web';
    
    if (!platformMap[platform]) {
      platformMap[platform] = 0;
    }
    platformMap[platform] += item.ms_played;
  });

  if (currentMonthForRacing) captureRacingSnapshot(currentMonthForRacing, false);
  if (currentHourForRacing) captureRacingSnapshot(currentHourForRacing, true);

  const allArtistsMapped = Object.entries(artistMap).map(([name, stats]) => ({ name, ...stats }));
  const topArtistsByTime = [...allArtistsMapped].sort((a, b) => b.msPlayed - a.msPlayed).slice(0, 100);
  const topArtistsByPlays = [...allArtistsMapped].sort((a, b) => b.count - a.count).slice(0, 100);

  const allTracksArr = Object.values(trackMap);
  const topTracksByTime = [...allTracksArr].sort((a, b) => b.msPlayed - a.msPlayed).slice(0, 100);
  const topTracksByPlays = [...allTracksArr].sort((a, b) => b.count - a.count).slice(0, 100);

  const historyByMonth = Object.entries(monthMap)
    .map(([month, msPlayed]) => ({ month, msPlayed }))
    .sort((a, b) => a.month.localeCompare(b.month));

  const platformUsage = Object.entries(platformMap)
    .map(([platform, msPlayed]) => ({ platform, msPlayed }))
    .sort((a, b) => b.msPlayed - a.msPlayed);

  const timeOfDay = [
    { period: "Morning (6-12)", msPlayed: timeOfDayMap["Morning"] },
    { period: "Afternoon (12-17)", msPlayed: timeOfDayMap["Afternoon"] },
    { period: "Evening (17-22)", msPlayed: timeOfDayMap["Evening"] },
    { period: "Night (22-6)", msPlayed: timeOfDayMap["Night"] }
  ];

  const skippedTracks = Object.values(skipMap)
    .filter(t => t.plays >= 10)
    .map(t => ({
      ...t,
      skipRatio: t.skips / t.plays,
      totalPlays: t.plays
    }))
    .sort((a, b) => b.skipRatio - a.skipRatio || b.totalPlays - a.totalPlays)
    .slice(0, 50);

  const discoveryByMonth = Object.entries(discoveryMap)
    .map(([month, artists]) => ({ 
      month, 
      newArtists: artists.length, 
      artists: artists.sort((a, b) => a.localeCompare(b)) 
    }))
    .sort((a, b) => a.month.localeCompare(b.month));

  const uniqueArtistsCount = uniqueArtists.size;
  // Obscure / One-hit wonders: Discovered artists that had exactly 1 meaningful play (unskipped > 30s)
  const allArtists = Object.entries(artistMap)
    .map(([name, stats]) => ({ name, ...stats }))
    .sort((a, b) => b.msPlayed - a.msPlayed);

  const oneHitWonders = allArtists.filter(a => a.count === 1).map(a => ({ name: a.name }));
  const oneHitWondersCount = oneHitWonders.length;

  const tracksByArtist: Record<string, Array<{ name: string; msPlayed: number; count: number; uri: string | null }>> = {};
  allTracksArr.forEach(track => {
    if (!tracksByArtist[track.artist]) {
      tracksByArtist[track.artist] = [];
    }
    tracksByArtist[track.artist].push({
      name: track.name,
      msPlayed: track.msPlayed,
      count: track.count,
      uri: track.uri
    });
  });

  return {
    totalMsPlayed,
    musicMsPlayed: allArtists.reduce((sum, a) => sum + a.msPlayed, 0),
    totalHoursPlayed: Math.round(totalMsPlayed / (1000 * 60 * 60)),
    totalPlays,
    topArtistsByTime,
    topArtistsByPlays,
    topTracksByTime,
    topTracksByPlays,
    historyByMonth,
    platformUsage,
    timeOfDay,
    skippedTracks,
    discoveryByMonth,
    uniqueArtistsCount,
    uniqueTracksCount: uniqueTracks.size,
    oneHitWondersCount,
    allArtists,
    oneHitWonders,
    tracksByArtist,
    artistRacingHistory,
    trackRacingHistory,
    artistRacingHistoryHourly,
    trackRacingHistoryHourly
  };
}
