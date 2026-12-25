export const ON_JUNIOR_2015 = '9ec86366ac6a1257db8a62eda1b32f57dc6cdfe23ec31943d78a64bb2c8ce992';

function book(url: string, hash: string, title: string, date: string, count: number) {
  return { url, hash, title, date, count };
}

export const MARITIME_2014 = book(
  'https://nbweightlifting.wordpress.com/wp-content/uploads/2015/08/maritimeopenresults.pdf',
  '501b24c3affee8efeca99bcb9c0c9a13018177a3319dfa668b5082646fc1f5a6',
  '2014 Maritime Weightlifting Open',
  '2014-09-13',
  30,
);
export const NOVA_SCOTIA_2014 = book(
  'https://nbweightlifting.wordpress.com/wp-content/uploads/2015/08/novascotiaopenresults.pdf',
  '498263dac331ee569cc980bb274704d83623555e512463b481b937859a414df2',
  '2014 Nova Scotia Open',
  '2014-11-29',
  29,
);
const NB_2015 = book(
  'https://nbweightlifting.wordpress.com/wp-content/uploads/2015/08/nbwa-provincials_2015-04-25-2.pdf',
  '224446b78887b1fdbdaeb97d945ef45b3cc58dcec9e6108f0561e177c217245b',
  '2015 New Brunswick Championships',
  '2015-04-25',
  16,
);
export const QC_SENIOR_2019 = book(
  'https://weightliftingcanada.ca/wp-content/uploads/2021/02/Senior-Provincials-2019-Quebec.pdf',
  '5caba75e6f121a9a49826b15366b99ecb15f144c6e5f7693114e26cb22b42c59',
  '2019 Championnat senior du Québec',
  '2019-11-02',
  79,
);
export const QC_JUNIOR_2019 = book(
  'https://weightliftingcanada.ca/wp-content/uploads/2021/02/2019-Junior-Provincials-Quebec.pdf',
  'a87404ae1e6a8f2cda7af3c110907bb9f52c456961f183b64d6ed3fef536b977',
  '2019 Championnat Junior du Québec',
  '2019-12-07',
  75,
);
export const QC_YOUTH_2020 = book(
  'https://weightliftingcanada.ca/wp-content/uploads/2021/02/Youth-Provincials-2019-Quebec.pdf',
  '133569d91bfa843501f586ee725dd69b0a8dfed64ddadeee503e85f757f2a2ed',
  '2020 Championnat Juvénile du Québec',
  '2020-02-22',
  62,
);
const GORDON_2020 = book(
  'https://weightliftingcanada.ca/wp-content/uploads/2021/02/GordonKayWomen2020.pdf',
  '4e47fd6cc851432040b4e4ce0febbac134150e9699411f996b38781f8a276f3c',
  '2020 Gordon Kay Masters',
  '2020-02-22',
  26,
);
const FORCE_2022 = book(
  'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultat_Club_Force_Vive_test_10_09_2022.pdf',
  '6f642c8907ccbe12a78837cb4fea1385a390702bfeafe26b683e388d2c1cef05',
  'Force Vive test-1',
  '2022-09-10',
  4,
);
const SENIOR_MEN_2022 = book(
  'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultat_sinclair_Hommes.pdf',
  '9791f9dce5f0be148a01e6ec313e123d31aeb0b5c517e875e79937f683eb34b3',
  'Championnats Sénior & Maître du Québec 2022',
  '2022-11-05',
  51,
);
const SENIOR_WOMEN_2022 = book(
  'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultat_sinclair_Femmes.pdf',
  'fa805f9371c5607efd18a04d38f75b2e29bac94eb24dde6a66d10a4d314808a7',
  'Championnats Sénior & Maître du Québec 2022',
  '2022-11-05',
  44,
);
const JEUX_2023 = book(
  'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultat_par_Categorie_Femme__Homme.pdf',
  '42d8967bf608419835bf65965fd7951d2184f34d995397dbf5a3c31d737f2c6e',
  '56e Final des Jeux du Québec Rivière du Loup',
  '2023-03-04',
  88,
);

export const REGIONAL_BOOKS = [
  MARITIME_2014,
  NOVA_SCOTIA_2014,
  NB_2015,
  QC_SENIOR_2019,
  QC_JUNIOR_2019,
  QC_YOUTH_2020,
  GORDON_2020,
  FORCE_2022,
  SENIOR_MEN_2022,
  SENIOR_WOMEN_2022,
  JEUX_2023,
];
