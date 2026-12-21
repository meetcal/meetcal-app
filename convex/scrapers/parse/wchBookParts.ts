import { ON_JUNIOR_2015 } from './wchRegionalArchive';

type Part = { title: string; date: string | null; ranges: [number, number][]; menStart?: [number, number]; equivalentHashes?: string[] };

const part = (first: number, last: number, title: string, date: string | null, ...otherPages: [number, number][]): Part => ({
  title,
  date,
  ranges: [[first, last], ...otherPages],
});

const WESTERNS = part(1, 3, '2019 Western Canadian Championships', '2019-03-30');
const JUNIORS: Part = { ...part(1, 2, '2018 Canadian Junior Championships', '2018-01-20', [6, 7]), menStart: [3, 0] };
const SENIORS: Part = { ...part(1, 7, '2015 Canadian Senior Championships', '2015-05-17'), menStart: [3, 17] };

const BOOKS = new Map<string, Part[]>([
  [
    'af99e00754bc6616e651093c703f041de3148b5be55b5c2f9c8849fd497711af',
    [
      WESTERNS,
      part(4, 6, '2019 Atlantic Cup', WESTERNS.date),
      part(7, 9, '2019 Ontario Championships', WESTERNS.date),
      part(10, 12, '2019 Classique Haltérophile Québécoise', WESTERNS.date),
    ],
  ],
  [
    'ad57759a9584f72b7e2adba737008d1014539c7411c21d0c0ac436d3014e70ae',
    [
      { ...part(1, 4, '2019 Canadian Junior Championships', '2019-01-19'), equivalentHashes: ['b52dd99f8509771ff351c523e69f69690757bbbb29bb54fdc7065694524f4b78'] },
      part(6, 7, '2019 Hokkaido Cup', '2019-01-26'),
      part(8, 8, '2019 Gordon Kay Masters', '2019-02-09'),
      part(9, 10, '2019 Peak Power Cup', '2019-03-23'),
      part(11, 12, WESTERNS.title, WESTERNS.date),
      part(13, 13, '2019 Alberta High School Championships', '2019-04-17'),
      part(14, 14, '2019 Farm Strong Cup', '2019-04-13'),
      part(15, 20, '2019 Canadian Senior Championships', '2019-05-19'),
      part(22, 22, '2019 OPF Open', null),
      part(23, 24, '2019 Valhalla', null),
      part(25, 26, '2019 Alberta Junior Provincial Championships', '2019-11-17'),
      part(27, 28, '2019 Alberta Senior Provincial Championships', null),
    ],
  ],
  [
    '94a25044c518f9112a133dc8b9f4dc981e026e84099e22f09d4613566e35a829',
    [
      {
        ...JUNIORS,
        ranges: [
          [3, 4],
          [10, 11],
        ],
      },
      part(17, 17, '2018 Hokkaido Cup', '2018-01-27'),
      part(18, 18, '2018 Gordon Kay Masters', '2018-02-10'),
      part(19, 19, '2018 Peak Power Open', '2018-03-03'),
      {
        ...part(20, 21, '2018 Western Canadian Weightlifting Championships', '2018-03-24'),
        equivalentHashes: ['0d97d158a1d600d2703547e42faab3fbde1582880d41111971fc8b6c79bab51d', 'c44975f29c024da85b9b877a906032517062f4cffa8d193c6a4c7a64875e806f'],
      },
      part(55, 56, '2018 Farm Strong Open', '2018-04-14'),
      part(57, 57, '2018 Edmonton High Schools', '2018-04-18'),
      part(58, 65, '2018 Canadian Senior Championships', '2018-05-20'),
      part(66, 66, '2018 Olympic Power and Fitness', '2018-06-16'),
      part(67, 69, '2018 Valhalla', null),
      part(70, 71, '2018 Alberta Junior Provincial Championships', null),
      part(72, 73, '2018 Alberta Senior Provincial Championships', null),
    ],
  ],
  [
    '39f3a87a91a8a0cf3ec632734eb76fbfb40ca1fe3ffe22264e9838f24ba45190',
    [
      {
        ...JUNIORS,
        ranges: [
          [3, 4],
          [10, 11],
        ],
      },
    ],
  ],
  [ON_JUNIOR_2015, [{ ...part(1, 3, '2015 Canadian Junior Championships', '2015-01-17'), menStart: [2, 7] }]],
  ['718eca6d378159c266e837a8e732db714c65290cba5a8fdfb09974dc7d605860', [part(2, 2, '2017 Canadian Masters Championships', '2017-05-13', [4, 4])]],
  ['5b06ae9e144ddc085de6e6b89efa3fe9681ab55a06fb14ceeb0be79e84997403', [JUNIORS]],
  ['5c04efdf83f9b04862abb5ed403de16a99949cb30295daf5c2249bae463fbbf1', [SENIORS]],
  ['847d713acfc748f0d5f3d03949b8d9580dc176667ca81ea9df1534ba708bbe50', [SENIORS]],
  ['9dd90b12c3eb2a3848df974c792e51a171dd4cde951190802e9fa96407b37cb6', [{ ...part(1, 3, '2013 Canadian Junior Championships', '2013-01-19'), menStart: [2, 0] }]],
]);

export const ALBERTA_WORKBOOK = 'd9fdb3e95ea4ec042408672e86e0a81fead2474b044479fefd1f622fa2c8559d';

const SHEETS: [string, string, string | null][] = [
  ['2013 sr Provs', '2013 Alberta Senior Provincial Championships', null],
  ['2013 peak power', '2013 Peak Power', null],
  ['2013 alberta cup', '2013 Alberta Cup', null],
  ['2013 ofp', '2013 OFP', null],
  ['2013 senior nats', '2013 Canadian Senior Championships', '2013-05-19'],
  ['2013 lazaraus open', '2013 Lazaraus Open', null],
  ['2014 hokkaido', '2014 Hokkaido Cup', null],
  ['2014 peak power', '2014 Peak Power', null],
  ['2014 alberta cup', '2014 Alberta Cup', null],
  ['2014 ross shep', '2014 Ross Shep', '2014-04-17'],
  ['2014 opf', '2014 OPF', null],
  ['2006 sr nats', '2006 Canadian Senior Championships', null],
];

export const WCH_BOOKS = new Map(
  Array.from(BOOKS, ([hash, parts]) => [
    hash,
    parts.map((section, index) => ({ ...section, suffix: index === 0 ? '' : `#page=${section.ranges[0]?.[0]}` })),
  ] as const),
);

export const ALBERTA_SHEETS = new Map(
  SHEETS.map(([name, title, date], index) => [name, { title, date, suffix: name === '2013 senior nats' ? '' : `#sheet=${index + 1}` }] as const),
);
