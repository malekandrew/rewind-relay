// SYNTHETIC Takeout entries, shaped like a real export (README → Input data). Never real data.

const vid = (n: number) => `vid${String(n).padStart(8, '0')}`; // 11 chars
export const VID = vid;

export const watch = (n: number, time: string, extra: Record<string, unknown> = {}) => ({
  header: 'YouTube',
  title: `Watched Test video ${n}`,
  titleUrl: `https://www.youtube.com/watch?v=${vid(n)}`,
  subtitles: [{ name: `Channel ${n % 3}`, url: 'https://www.youtube.com/channel/UCtest' }],
  time,
  products: ['YouTube'],
  activityControls: ['YouTube watch history'],
  ...extra,
});

export const music = (n: number, time: string) => ({
  ...watch(n, time),
  header: 'YouTube Music',
  titleUrl: `https://music.youtube.com/watch?v=${vid(n)}`,
});

export const removed = (n: number, time: string) => {
  const url = `https://www.youtube.com/watch?v=${vid(n)}`;
  const { subtitles: _drop, ...w } = watch(n, time);
  return { ...w, title: `Watched ${url}`, titleUrl: url };
};

export const ad = (n: number, time: string) => ({
  ...watch(n, time),
  details: [{ name: 'From Google Ads' }],
  description: 'Watched at 10:00 AM',
});

export const post = (id: string, time: string) => ({
  header: 'YouTube',
  title: 'Viewed A test post',
  titleUrl: `https://www.youtube.com/post/${id}`,
  time,
  products: ['YouTube'],
  activityControls: ['YouTube watch history'],
});

export const other = (time: string) => ({
  header: 'YouTube',
  title: 'Used Shorts creation tools',
  time,
  products: ['YouTube'],
  activityControls: ['YouTube watch history'],
});

export const search = (q: string, time: string, header = 'YouTube') => ({
  header,
  title: `Searched for ${q}`,
  titleUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(q).replace(/%20/g, '+')}`,
  time,
  products: ['YouTube'],
  activityControls: ['YouTube search history'],
});

export const askYoutube = (time: string) => ({
  header: 'Ask YouTube',
  title: 'What is a test?',
  time,
  products: ['YouTube'],
  activityControls: ['YouTube search history'],
});

/** Newest first and not strictly sorted, like a real export. */
export const WATCH_FILE = [
  watch(1, '2024-03-05T10:00:00.000Z'), // newest watch of video 1
  watch(2, '2024-03-04T09:00:00.000Z'),
  music(3, '2024-03-04T12:00:00.000Z'), // out of order on purpose
  ad(4, '2024-03-03T08:00:00.000Z'),
  removed(5, '2024-03-02T08:00:00.000Z'),
  post('UgkxTestPost1', '2024-03-02T07:00:00.000Z'),
  other('2024-03-01T07:00:00.000Z'),
  watch(1, '2024-03-01T06:00:00.000Z'), // older repeat of video 1
  watch(6, '2024-02-28T06:00:00.000Z'),
];

export const SEARCH_FILE = [
  search('Cats  Playing', '2024-03-05T09:00:00.000Z'), // repeat of "cats playing" (case/spacing)
  search('lofi beats', '2024-03-04T11:00:00.000Z'),
  askYoutube('2024-03-03T11:00:00.000Z'),
  search('cats playing', '2024-03-01T05:00:00.000Z'),
  search('piano cover', '2024-02-29T05:00:00.000Z', 'YouTube Music'),
];
