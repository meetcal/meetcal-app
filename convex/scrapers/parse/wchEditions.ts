import { ALBERTA_RANKINGS, BC_RECORDS_URL, NOVA_SCOTIA_RECORDS, ON_RECORDS_URL, ON_RESULTS_URL, ONTARIO_MASTERS, ONTARIO_SENIORS, QC_EVENTS_URL, SK_RESULTS_URL } from '../../lib/wch';
import { REGIONAL_BOOKS } from './wchRegionalArchive';
import { ALBERTA_SHEETS, ALBERTA_WORKBOOK, WCH_BOOKS } from './wchBookParts';

type DatedEdition = { title: string; date: string; evidence: string; hashes: string[] };

const edition = (date: string, title: string, evidence: string, ...hashes: [string, ...string[]]): DatedEdition => ({ date, title, evidence, hashes });

export const ALBERTA_2005 = edition(
  '2005-12-10',
  '2005 Alberta Junior and Senior Provincials',
  'https://drive.google.com/uc?export=download&id=172jqH5f8DqKFU6x5tcbPFI65Cn_6Yt02',
  'b6b211649aa60fc481f580551ae414936f685c5edf8728c0d5023bce3be1de68',
);

export const SK_JUNIOR_2020 = edition('2020-12-30', '2020 Saskatchewan Junior Provincial Championships', SK_RESULTS_URL, '874187c740f6a265750d2699bc345d0b68a4b18432991692e132b02cd646fba7');

export const BC_PROVINCIALS_2026 = edition(
  '2026-03-29',
  '2026 Jr/Sr Provincials',
  'https://bcweightlifting.ca/event/2026-jr-sr-provincial-championships',
  '6fdbca450deff6d19d5eb249d70fa563d10f745acc1d6ff2e1681a69b09dbc29',
);

export const WCH_EDITIONS: DatedEdition[] = [
  ALBERTA_2005,
  edition('2021-08-29', '2021 OPF Open', ALBERTA_RANKINGS, '1cf6be233c02016cf23fba7bd696e03908319d02b4d13608c6fde2048d6f84af'),
  edition('2013-11-09', '2013 Ontario Open - Mississauga, ON', ON_RECORDS_URL, 'a6b0bf5548931b248f3e26cd969fcb5c42ea4abd3e13c2ae9826ce3ebfa33712'),
  edition('2014-07-12', '2014 Young Hercules - Ottawa, ON', 'https://drive.google.com/uc?export=download&id=1oVBa3qWudp5ibyphNNLQ2IfiTAbtwSnh', 'e2faee950afb55340ff7d9a875044886fda1663c8dcdfa864d79795fdba3dfb3'),
  edition('2025-05-03', '2025 Northern Open', ON_RESULTS_URL, 'cf0378e9bea9a17b4ccb1e94b6fdca0e48556a9c4dd89d3633b46e801491206e'),
  edition('2015-11-08', '2015 Fall Classic - Toronto, ON', ON_RESULTS_URL, 'f1d5676d97013faa92d99b0340bdf3c1f8255e4f3b956fc565964440af6bcff1'),
  edition('2016-11-06', '2016 Fall Classic - Mississauga, ON', ON_RESULTS_URL, '3cbe514bbd2fe3534eec92f34679ef7f6b0c1a67077e0660192ce551d772bb05'),
  edition('2017-03-26', '2017 Ontario Championships - Belleville, ON', ON_RESULTS_URL, 'b9d6df7d6a2049c442e560aee6d96192d58cb9aba6885be250b6be87b3a3b2bd'),
  edition('2016-04-24', '2016 Canadian Masters Championships', ONTARIO_MASTERS, 'ded31f30811141b9d15cd57bf2f9b7ba5412a45055dc493cbf7bec02c865d580'),
  edition('2008-01-19', '2008 Canadian Junior Championships', BC_RECORDS_URL, '5434243d38619cb37acff58d93870d5beb763eddbe5226e3e2cb9d01497d9767'),
  edition(
    '2013-05-19',
    '2013 Canadian Senior Championships',
    ONTARIO_SENIORS,
    'df73bb9aea714a8a7d0199188b676d3b780232cf3ce0bc31ef17ab2632615815',
    ALBERTA_WORKBOOK,
  ),
  edition(
    '2014-05-18',
    '2014 Canadian Senior Championships',
    'https://weightliftingcanada.ca/wp-content/uploads/2021/02/CCSR-2014_resultats.pdf',
    'f7f25db4db73538d64bea6c377d3f8705686a740fb30b0f806493c9b8433aa84',
    '320a7a8d23292107b4bb789039e208f0a3295a24da1b1add6192d8b610c2ad20',
  ),
  edition('2015-01-24', '2015 Canadian Strength Symposium', SK_RESULTS_URL, 'f8ceb023442cbddb69fe697fb5beef61de00bdf130125f5c592d50083b497038'),
  edition(
    '2015-05-17',
    '2015 Canadian Senior Championships',
    ONTARIO_SENIORS,
    '847d713acfc748f0d5f3d03949b8d9580dc176667ca81ea9df1534ba708bbe50',
    '5c04efdf83f9b04862abb5ed403de16a99949cb30295daf5c2249bae463fbbf1',
  ),
  edition(
    '2015-05-30',
    '2015 OPF Open',
    'https://drive.google.com/uc?export=download&id=1YGozPNbX9lg_mX3bttUA9IOc9EcNn8Eo',
    '663901146116edd8a322e8d3f2f20c50ea5499079274d91de56a462a7f01d5ad',
  ),
  edition(
    '2016-01-16',
    '2016 Canadian Junior Championships',
    'https://www.saskweightlifting.com/s/Canadianjr2016results-1.pdf',
    'e9e1d0b066384aa11b14da0ee3a89f454065f2b6a1e620cd598ec511f9018291',
  ),
  edition(
    '2016-04-02',
    '2016 Western Canadian Weightlifting Championships',
    'https://mbweightlifting.net/wp-content/uploads/2016/02/wcc2016.pdf',
    '8fa2df505b5f1dd08d76e3d19ce4302db0d7dc049ee2657d07364190039d7b8c',
  ),
  edition(
    '2017-05-13',
    '2017 Canadian Masters Championships',
    'https://www.saskweightlifting.com/s/canadain_masters_FinalResults.pdf',
    '718eca6d378159c266e837a8e732db714c65290cba5a8fdfb09974dc7d605860',
    '2713d4cb5ca0d231fc67c155eb3cae8ceb03eb69a126d9d0d4b7e7e5340d28e1',
  ),
  edition('2018-06-17', '2018 Canadian Masters Championships', ONTARIO_MASTERS, '228b1401eee035649c933c8f2bd20bbc087a3519a8752b04aea19bac6ec82b49'),
  edition('2019-01-12', '2019 Titan Open', SK_RESULTS_URL, '35a40885266e4d53a9fb3f7791b2819128398af7652946ce9ae5c1e6e849c727'),
  edition('2019-04-28', '2019 Canadian Masters Championships', ONTARIO_MASTERS, '7db5628093e8556031ca3ddbe0dbc3fa6c3b5650c8ff259a26a0e5b40f3aa35f'),
  edition(
    '2019-05-05',
    '2019 Spring OWA Club Challenge',
    'https://dfc25e69-2758-4ddc-9214-ddd525cc4587.filesusr.com/ugd/eb4e67_0062eece8de34e4292864bd04e2b688e.pdf',
    '8248b57ccd7dbb7be5e85143dac2ce0c2c2f13096ea005d88e644a6e7ac42b60',
  ),
  edition(
    '2019-12-07',
    '2019 Championnat Junior du Québec',
    'https://weightliftingcanada.ca/wp-content/uploads/2021/02/QC-Junior-Championships.pdf',
    '7237bf237049360793ae78ec9dcf3578273d4102f227b83c22784975988d08de',
  ),
  edition(
    '2020-01-18',
    '2020 Canadian Junior Championships',
    'https://weightliftingcanada.ca/wp-content/uploads/2021/02/CCJR_2020_Resultats.pdf',
    '06cdb2fe1f3c991a6cb66506c3f8b536fbd2e71e8334cdbe2062ae71739ade01',
    '6c79243f55cb8d692a36065322f977554b307aa80e08582aa8ffab53cb5ae7a5',
    '2a88598567dc97f339532fe7e64d4647662e7886cd44d1bdf38bb955a02e8b03',
  ),
  edition('2020-02-22', '2020 Gordon Kay Masters', ALBERTA_RANKINGS, '9de6e87f664a27cf634e3289e8a414260ce1f01e86b1dab02751ad151992f690'),
  edition(
    '2020-10-03',
    '2020 Valhalla Open',
    ALBERTA_RANKINGS,
    '8173367dab0c7da7f9e6972447981de9d4052609b792f115a6a2121ce162ae48',
    'fe61bcad840b400482751ef0aa58f959a630c0e9695aa581ccfedfc0f462e0b7',
  ),
  edition(
    '2020-11-14',
    '2020 Alberta Junior Provincial Championships',
    ALBERTA_RANKINGS,
    '77f260ff2d52b19d1200754a871d6a76030feb0bb7e2ce8e18662e6d8b600a58',
    '68fe8cdaa24e5cef05353a3a4b5daa3cee82a89bebf2945eb2e8aa58ffa1f76a',
  ),
  SK_JUNIOR_2020,
  edition(
    '2021-01-25',
    '2021 A&R Memorial Online Qualifier',
    'https://bcweightlifting.ca/results/a-r-memorial-2021-online-qualifier',
    '9afb18006aa04683ab39886e96fbe0d6b9b0fb432af996910d4f247c1e79000c',
  ),
  edition(
    '2021-03-07',
    '2021 Virtual Test Event',
    'https://drive.google.com/uc?export=download&id=1mzdqlk0rJppd3nB88-KC6TWJQ2tNqdBF',
    '27c839367f198bff835ac99fc3b15cfe2c4affd7eb57b936c0a6905a1acf3f33',
  ),
  edition('2021-03-14', '2021 Saskatchewan Masters and Senior Provincial Championships', SK_RESULTS_URL, '3beda652e69304af349edeae73043de54cd8c19a37c6d5ce6c735c943047dedb'),
  edition(
    '2021-03-28',
    '2020 Ontario Championships',
    'https://drive.google.com/uc?export=download&id=1pAYe8DYMVjQ9PTemSQxRSdpQ3djYxcZq',
    '579cf6f361d44007a102cf2c43aaa9b956cd64b4ef73f10613e1ef6d36f59a6a',
    '0b6ac471cd7a4c9b07f1fbddf50ea40379f74c81b10a6fcc954802d5004a5114',
  ),
  edition(
    '2021-05-30',
    '2021 Canadian Masters Championships',
    ONTARIO_MASTERS,
    '5851aacf6ff22b8a480b06f85a6185cb2cfe1ce5e8339bab6547c152658cfe5d',
    '573afcba77e274a978951f11523ecfa97427e94794c4edefbe2ee7c6811ce3e9',
  ),
  edition('2021-06-27', '2021 Vancouver Classic', 'https://bcweightlifting.ca/event/2021-vancouver-classic', '2755f5a49cee8ffc7d52da712cecbe37f56097a9932a9b6f922e4f2fe16283ce'),
  edition('2021-09-20', '2021 Fall Interclub', 'https://bcweightlifting.ca/event/2021-fall-interclub', '9870607351035fa6116fd3defb57bc50b00cf2d876132fbeaa3d62046fd129f3'),
  edition(
    '2021-12-04',
    '2021 Ontario Youth Championships',
    'https://eb4e6730-dec2-429b-b6e0-881452603ddb.usrfiles.com/ugd/eb4e67_e129bd75bbbd471a9e49a0a79f525bd3.pdf',
    'e54a93f129fe2be088f9237bd4824abed536fc5e089e236ddd66870185af992e',
  ),
  edition(
    '2021-12-04',
    '2021 Ontario Junior Championships',
    'https://eb4e6730-dec2-429b-b6e0-881452603ddb.usrfiles.com/ugd/eb4e67_dc6fdd22130f4495a23f4f8d0e8900eb.pdf',
    '6bb3df7f12b6f743c2c1e98f510f0f451e0916294ee09c7fc958877a412056a4',
  ),
  edition(
    '2022-03-19',
    '2022 Variety Village Open',
    'https://drive.google.com/uc?export=download&id=1DOOJZjHj0su_TPTMiGnPbEsDgr44BxtY',
    '022c7e40aae7395053fff226691d2016a20db8e8ec1b6af9148907308a01aef4',
  ),
  edition('2022-04-24', '2022 Spring Interclub', 'https://bcweightlifting.ca/event/2022-spring-interclub', '96252935f4408e31467fbf056c8ab43b6eedb2749b4065b2b615afeace5da1e9'),
  edition('2022-05-01', 'Tournoi Collégial & Universitaire + Mini FHQ', QC_EVENTS_URL, '9ab39205233cee0e20d1e1bf5112b921c5314eb454c0bf839533942e60a86de9'),
  edition(
    '2022-05-28',
    '2022 SWA Everyone Welcome Meet',
    'https://drive.google.com/uc?export=download&id=1cwBuWH6r_NflWj6QZvUmP5v1Qj_Q2sKb',
    '29bfccd367b31d5cf2bf04f97cf6e40db0eaf97e52b0f4607840cedadaec680b',
  ),
  edition('2022-07-10', '2022 Canadian Masters Championships', 'https://www.onweightlifting.ca/news/1000', 'eed3c11c8a79d49bd4d5e8ea7cee7e9d58d19c23a4f1d5706e156aa2dc6cd6c2'),
  edition(
    '2022-10-16',
    '2022 Island Invitational',
    'https://bcweightlifting.ca/event/2022-island-invitational',
    'ca07704cabecc28ef9b1d8a24bb7f332cda7feee67713ae61170c621e1e3874e',
  ),
  edition('2022-12-10', 'CFDO Défi des Fêtes', QC_EVENTS_URL, '0c7efac9df2886f6a0c32b9ff18e2d83be6bccac8ac594eacdf3d562744f8cb6'),
  edition(
    '2022-12-16',
    'La classique de Noël club les Athlétiques',
    'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Competition_16_decembre.pdf',
    '663d0cb1f91f2707bb1f6dfd547ca4f7a27ff0bf9242a714e19441434ee48a4e',
  ),
  edition(
    '2023-01-21',
    '2023 Variety Village Open - Scarborough, ON',
    'https://drive.google.com/uc?export=download&id=1Hj56y6e6NcL69v-McleEOXz9If4M8Kyx',
    'be390cd8b6de482475c8fe0722ba7beda77f6cfd4e91b312c2384b61c5544a53',
  ),
  edition(
    '2023-02-05',
    '2023 A&R Memorial',
    'https://bcweightlifting.ca/2023%20A%26R%20Memorial%20-Combined%20Results%20Rotated.pdf?downloadable=1',
    '4aa6e005fd42853334a9e1ebedf53d36a070af4d9409d21bf177e0c31563b841',
  ),
  edition('2023-02-22', '2023 Saskatchewan Winter Games', SK_RESULTS_URL, '092ad91b5488e0b14b46a12797ffd72b64a6e736137fc200d061ad2d163c4bf0'),
  edition(
    '2023-03-05',
    '2023 BC Masters Provincial Championships',
    'https://bcweightlifting.ca/documents/results/2023%20BC%20Masters%20Provincial%20Championships%20-%20Results%20%282%29.pdf',
    '47ae87befd44a86e8c06f140b92d236976abe3d1606cb0d03638d4b96d125573',
  ),
  edition(
    '2023-04-18',
    'Test étudiant - La Magdeleine',
    'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultat_Test_G_B_18_04_2023.pdf',
    '79974ec5ce1bec10ae63db37411fa7c7a5f2716615725ab7e148523d699faba9',
  ),
  edition('2023-04-21', 'Régional Saguenay', QC_EVENTS_URL, '76eff55a251fd948b84872272258b1c09be4cf6c47c4dbdd2bc832061a601bd9'),
  edition(
    '2023-04-23',
    '2023 Spring Interclub',
    'https://bcweightlifting.ca/results/2023-spring-interclub-results',
    'ebd292c2a4cd741beb5ff40142629189bc59baf4a900f98172bbc4c74c1457bc',
  ),
  edition(
    '2023-06-04',
    '2023 Canadian Junior Championships',
    'https://weightliftingcanada.ca/wp-content/uploads/2023/09/Results-Package.pdf',
    '2484cb75d1debe2ec8d84b8104bb966111dccd5db4d99b83950299f6f65b4065',
    '3944c1615b8407fe57e1f4c11defca84594c83b46de9e1ba41e2ab7a49b3896e',
    'a044b7f7bda6f330ef453157dbdcdc11b7ec80bdd5abbd91419f5999d83af2fb',
    'ae6021adc82d9fa56ba77b3d34d5128cd2e47871459da7e32e1d130941bd7388',
    'baa10699bdd339f9c9e0387f9c1bc29c522cdc42d21f42050ef1db580c39dc49',
  ),
  edition(
    '2023-07-16',
    '2023 Canadian Masters Championships',
    'https://wchm.ca/wp-content/uploads/2026/07/2023-Canadian-Masters-Championships-Results-FINAL-.pdf',
    'faf41eb9182dc091060a474f97936a593b09535d98c70097905536ea756ce5c9',
    'ef9475e0595156eacd5574fa4668a1dfc3131f8d5d9c11eb3afa5f3e0292f08b',
    '89a4f3c48624f74a0ca2a808e73939a34293b9c0c5f9305e4290504835c40091',
  ),
  edition(
    '2023-12-02',
    '2023 Okanagan Weightlifting Championships',
    'https://bcweightlifting.ca/documents/2023%20Okanagan%20WL%20Championships%20Results.pdf',
    '4b8c50e14e85a9d44f9d56ae01497f09d8ff7ad9fe39b59d38791147d390f11d',
  ),
  edition(
    '2023-12-09',
    '2023 Junior Winter Open',
    'https://bcweightlifting.ca/results/2023-junior-winter-open-results',
    'fc45564b0033eae206ea470460e87647c20ed5798a426130f0b086fd102458d3',
  ),
  edition(
    '2024-01-28',
    'Finale régionale de l’Est-du-Québec',
    'https://www.fedhaltero.qc.ca/Uploads/R____sultats_final_r____gional.pdf',
    '71ca73f21248ab15e57041de5fe503561adeb71f4d16194145489241306833a6',
  ),
  edition(
    '2024-03-03',
    '2024 BC Masters Provincial Championships',
    'https://bcweightlifting.ca/documents/2024%20Masters%20Provincial%20Championships%20-%20Results.pdf',
    'afcd867c35f43256d5815dd1a32f489a6e5743875a3702f0e921705722176ef9',
  ),
  edition(
    '2024-03-17',
    '2024 Senior Provincial Championships',
    'https://bcweightlifting.ca/event/2024-senior-provincial-championships',
    'e8fc30060896b094a1be32c815d1c28ca3a1710fad1c2d90c9a435aa9099a6e9',
  ),
  edition('2024-03-23', '2024 Atlantic Cup', NOVA_SCOTIA_RECORDS, 'b08669eb8357f428d13f391623dfc850dcd4fbf579e6b953883dfe9e8d8706bd'),
  edition('2024-04-20', 'Match #5 régional du club de la Machine-Rouge', QC_EVENTS_URL, 'b74335f738e168e6effc0a0fa195394b7256f082c4ec8f2d1f304cca0dba7f68'),
  edition(
    '2024-05-04',
    '2024 Northern Ontario Open',
    'https://www.onweightlifting.ca/_files/ugd/51aedf_3885659935ff4930abe8f3342c5fbde6.pdf',
    'd5fa7d95da7e878db3127a685d65e25b788b591b5207f923b388df3ac9d22ac3',
  ),
  edition(
    '2024-07-14',
    '2024 Canadian Masters Championships',
    'https://mastersweightlifting2024.ca/welcome-letter/',
    'fd9f3992eb362609be22f99795ee4d4736bf71d57be983ada04c4e919df6e58b',
    'd15be7b3d983223ffa5d0d9799cddc291b7b85e4567213ea74462e9da6a841c4',
  ),
  edition(
    '2024-08-11',
    '2024 Ogopogo Weightlifting Championships',
    'https://bcweightlifting.ca/event/2024-ogopogo-weightlifting-championships',
    'f2930ff2c21280d0c4c34e341121e3ac2775172213b2731f99af2c5565238f97',
  ),
  edition(
    '2024-08-24',
    '2024 Young Hercules',
    'https://dfc25e69-2758-4ddc-9214-ddd525cc4587.filesusr.com/ugd/8c0607_72504834236648f7bddfbeacea7102e2.pdf',
    '718b983798d9a84cffaf59c86e6a0eaa15541a68de8b97134e310d859b686365',
  ),
  edition(
    '2024-08-31',
    '2024 Summerfest',
    'https://drive.google.com/uc?export=download&id=14bSqszdcvzdZyah6vctD2TQxmSPTB18G',
    '805aa436748d685315166d2ac740fa5333c2751f5ce32d34e428454dbee583db',
  ),
  edition(
    '2024-09-28',
    '2024 Ontario Classics',
    'https://drive.google.com/uc?export=download&id=1Khui1rwPAC-AVGbkMd7muUA7J6qotUgo',
    'cf6a9f352212dd25df3a948330e01a2f7c1b6775d051f936405406d25a13c2d9',
  ),
  edition(
    '2024-10-05',
    '2024 Ray Hamilton - Bob LeClair',
    'https://dfc25e69-2758-4ddc-9214-ddd525cc4587.filesusr.com/ugd/8c0607_268e0cb649f141f68c36fd307f5de061.pdf',
    'dc5d7886b4be5401bba8404955a342dd06284ef8afddeaa518f2b63469e189fa',
  ),
  edition(
    '2024-10-05',
    '2024 Chalk ‘n Awe',
    'https://www.saskweightlifting.com/blog/2024/9/23/volunteers-are-needed-for-chalk-n-awe-oct-5th',
    'cffbd9563acd5436be2586fdc60e1ad6f3c64190384e5ffabb96b4aec59c6671',
  ),
  edition(
    '2024-11-16',
    'Automnale #1 - Haltérophilie de Beauce',
    'https://www.fedhaltero.qc.ca/Uploads/Automnale__1.pdf',
    '440c62de01777c2eb89a72a44d6fdfb5dcacb199a708fb3c17e041669f50d004',
  ),
  edition(
    '2024-11-30',
    '2024 Nova Scotia Championships',
    'https://weightliftingcanada.ca/wp-content/uploads/2022/09/2025-Qualifying-Competitions.pdf',
    'f31615c3b2d350bebec30e5a1e1201c1728853228934338b8c4d7854a508a643',
  ),
  edition(
    '2024-11-30',
    '2024 Youth and Junior - KiloStalk W.C.',
    'https://www.saskweightlifting.com/blog/2024/11/2/sask-youth-junior-competition',
    '5df1b91b504afedddf11d69ea5ba6c923e65d24a36fb2b33eadd689d94fabf16',
  ),
  edition('2024-12-08', '2024 Winter Open', 'https://bcweightlifting.ca/event/winter-open-2024', '754f5aaea39aed6ff3e802cfed7c003f8e7699b2fdb23a9075594ef5d618eb19'),
  edition(
    '2024-12-22',
    '2024 Canadian Youth Championships',
    'https://weightliftingcanada.ca/wp-content/uploads/2020/09/Reglements-Championnats-Nationaux-Jeunesse-2024-FR.pdf',
    'e55461a40a5ceff4cca7e2ef6b08080e38c28046cf2bd10a8a02ebc8a767dfb2',
  ),
  edition('2025-02-01', '2025 Sask Open - 306 W.C.', 'https://crossfitcl.com/events', '514f48f66d34ef6cc31d191b4b488962fc9eef1eade5830ccb33fc402e5b3d7f'),
  edition(
    '2025-02-01',
    '2025 All Elite Showdown',
    'https://bcweightlifting.ca/event/2025-all-elite-showdown-last-chance-qualifier',
    '47b1cded88552c24fadea612d4d1b5276ac098d8adb92dcf0d20770a4fdd9363',
  ),
  edition(
    '2025-03-09',
    '2025 JR/SR Provincial Weightlifting Championship',
    'https://bcweightlifting.ca/event/2025-senior-provincial-championships',
    '18a48fd285326d86d2867eef8fe9ecccfbcee868f155e5e93397272490f6c444',
  ),
  edition(
    '2025-03-15',
    '4e Coupe d’Amitié du Club Gros-Bill',
    QC_EVENTS_URL,
    '9428d6bef84aea4dbbdbbb375e5adb3d73cbcef5c9d5114e26c00e50a3b1cb50',
    '6a382c3c31a96432b99594db7f4c59a3bb60009b65fd134e2cf145f1d1dd7752',
  ),
  edition(
    '2025-03-15',
    '4e régionale - Machine Rouge',
    'https://fedhaltero.qc.ca/gestion/telechargements/docs_fede/Resultats_Femmes.pdf',
    'c85c7d7f75845806fb9f77ebe7ddbb4460acd1d56e0157a5d3bea36c064fba3e',
  ),
  edition(
    '2025-03-16',
    '2025 Saskatchewan Junior and Senior Provincials',
    'https://www.saskweightlifting.com/blog/2025/2/18/juniorsenior-provincial-championship',
    '46b6ffebcff656207ab92afde18e336257e51efe51e710c61cb08cce57c8a230',
  ),
  edition(
    '2025-03-30',
    '2025 BC Masters Provincial Weightlifting Championships',
    'https://bcweightlifting.ca/event/2025-masters-provincial-championships',
    '7d1f4ad3d15122b2f0bb290d935faf3c48e4952c5d2c99edb10a2b933ca879a4',
  ),
  edition(
    '2025-04-26',
    '2025 Saskatchewan Masters Provincials',
    'https://www.saskweightlifting.com/blog/2025/3/17/masters-provincials',
    'a01991790a1fd36cbd591f9c6ab9fbd0d3a5d24779b842cb5a7799a81d5ff0f7',
  ),
  edition(
    '2025-05-03',
    '2025 Junior Spring Open',
    'https://bcweightlifting.ca/documents/2025-05-03%20Junior%20Spring%20Open%20Results.pdf',
    '29d48e018f92966b4cd80855116306a9c32bb8cfdd2eeb6f250219c71e434ee3',
  ),
  edition(
    '2025-05-18',
    '2025 Canadian Senior Championships',
    'https://dfc25e69-2758-4ddc-9214-ddd525cc4587.filesusr.com/ugd/8c0607_fd268d8f66904ffab0a29a24f05e7bd6.pdf',
    '7d5b6329fa7a20324210e3131a0840b636a0326cb5bd9c9d5c61e37eedefec7d',
  ),
  edition(
    '2025-06-08',
    '2025 Canadian Junior Championships',
    'https://www.saskweightlifting.com/s/Final-Draft-Regulations-2025-Canadian-Junior-Nationals-April-23.pdf#page=3',
    'e9060479f4a8593542ab300b2d33bc617af405f7afecc013272f757763867dab',
    'a64326450fc72f83a95565254ce67d162934c020cabffbe782e58d5426536021',
    'd1cf0f03d0459407b5743cf02c35a7c1a8d319aa523bc1ba0c1a8d1b734327a6',
    '076329afb81456238e6844f2e12426d7da5c98cf107bbe1aad4828739390f4a2',
  ),
  edition('2025-06-21', '2025 Vancouver Classic', 'https://bcweightlifting.ca/event/2025-vancouver-classic', 'f77b21992488f786db18ce2c5aab72a513606a84145a47c475ae3511e140cbe2'),
  edition(
    '2025-06-29',
    '2025 Canadian Masters Championships',
    'https://wchm.ca/2025-wchm-board-news/',
    '7d14ce1aefa23c660afe77a5ce01ed922688db777d5b8991ca94fd082330cf30',
    'e76b4bb45fbb5b1f5b71a8a3bbdf28d07b04f66b984a24f41a43767cf9d22437',
  ),
  edition(
    '2025-08-09',
    '2025 Ogopogo Weightlifting Championships',
    'https://bcweightlifting.ca/event/2025-ogopogo-weightlifting-championship',
    '00f052e5d78d8c1112b450a0a5b5cc2ba71acc10b562993746604d64c9bbba79',
  ),
  edition('2025-09-06', '2025 Ironstone Fall Classic', NOVA_SCOTIA_RECORDS, '95af7a9ee8940ba254b073277fca7de710ab46cb2d5455a1dc71102136169a5b'),
  edition('2025-09-27', '2025 Ontario Classic', 'https://www.onweightlifting.ca/ontario-results', 'dec6d1df43a5eefca65da590bc860c068a5d184d7d0689f02d5aabf95695cf36'),
  edition(
    '2025-10-04',
    '2025 Chalk ‘n Awe',
    'https://static1.squarespace.com/static/685dc165bd03a315d8339c73/t/695eb8599314767beb92eb66/1767815257336/306%2BW.C.%2BOpen%2BTechnical%2BPackage.pdf#page=2',
    '2f1d76e490718ee64e7b622682f7240cc7abf3cc1ff6da2466999c6ccef508fa',
  ),
  edition(
    '2025-11-23',
    '2025 Western Canadian Weightlifting Championships',
    'https://mbweightlifting.wordpress.com/competition-results/',
    'e18467325d630dbf48f77ca4a399ed6261d683927e75d14eca9822872cdc20ed',
    '7181438b2c19dc2020e94bcdfedfe0501954087a6a92fdadc72b5796b94cecbd',
    '4027647b38fd22db7da156d5152df261fbdb0941bb145d436b9ed95821920472',
  ),
  edition(
    '2026-01-24',
    '2026 Kaos on the Platform',
    'https://weightliftingcanada.ca/wp-content/uploads/2022/09/2026-Qualifying-Competitions-NEW.pdf',
    '2d5092f9c216af64620d99611a3022b95f6174f3d41db1486868e5b96a9f21ba',
  ),
  edition(
    '2026-01-24',
    'Finale régionale JDQ 2026 Lac St-Louis',
    QC_EVENTS_URL,
    '4d6cd5f650f1fb975fa3aec941797c741c6e35a4a8df4e64c4204e44f326acc2',
    'e35f809e4c447837b760014440bcb4f26d49de1aaf720beff57310a66db407da',
  ),
  edition(
    '2026-01-24',
    'All Elite Showdown 2.0 (2026)',
    'https://bcweightlifting.ca/event/2026-all-elite-showdown-last-chance-qualifier',
    'd2f0fd0aba906e4a0eb5ec71728afec405dc9e26cf211d7ee7833eb7bdb87136',
  ),
  edition(
    '2026-02-07',
    '2026 Sask Open - 306 W.C.',
    'https://static1.squarespace.com/static/685dc165bd03a315d8339c73/t/695eb8599314767beb92eb66/1767815257336/306%2BW.C.%2BOpen%2BTechnical%2BPackage.pdf',
    'e145a85335c5e73aca0d1d78f71bb2cf1c705f216214e03e82ccf174cc5fab43',
  ),
  edition(
    '2026-02-21',
    '2026 Saskatchewan Winter Games',
    'https://www.saskweightlifting.com/blog/sask-games-2026',
    '74a0520a01e75c435ccb0a9bf61244d26b8de4f79e2eca5df03d9c46a6bbf11c',
  ),
  edition(
    '2026-02-28',
    '2026 Ontario Masters Open',
    'https://drive.google.com/uc?export=download&id=1D7AHBFR6z7hG6g58FXhvqucSHhlZJtDm',
    '4ce05e81f7e2b74a19ebb2e5276006307805353bc5cb9240c3f6e9561baf73e9',
  ),
  edition(
    '2026-03-01',
    '2026 Masters Provincial Championships',
    'https://bcweightlifting.ca/event/2026-masters-provincial-championships',
    'ac7c61ba31128d8cf391fafb97f14f55a12f9b81e32a5b80e01f6e7fbf022ae6',
  ),
  edition(
    '2026-03-21',
    '2026 Saskatchewan Junior and Senior Provincials',
    'https://www.saskweightlifting.com/upcoming-events/juniorsenior-provincials',
    '6b7929270409b56e8a3404ffabf0b1792c13fd023e61728906cb7a5305261878',
  ),
  edition('2026-03-28', '2026 Atlantic Cup', 'https://nsweightlifting.ca/events/', '76605ff86b35b3899005cdc2fa1fe0e441cdb7c32878a04c7714a31210e2b7b2'),
  edition(
    '2026-03-28',
    'Classique Sébastien Groulx 2026',
    'https://www.fedhaltero.qc.ca/Uploads/R____sultats_Classique_S____bastien_Groulx_28_mars_2026.pdf',
    'e8481fc9b43e549e2174eec48035cd4b571950abe7d5835c43a145d5b6444e18',
  ),
  BC_PROVINCIALS_2026,
  edition(
    '2026-04-11',
    'Tournoi Provincial des Jeunes et Minis Louis-Cyr 2026',
    'https://www.fedhaltero.qc.ca/Uploads/R____sultats_Louis_Cyr_11_avril_2026.pdf',
    'aa68cca1e44018f059b9a0be533744859c9f0e7d65b31ac5d3c9eacc4ffd2820',
  ),
  edition(
    '2026-05-02',
    'Championnat Étudiant et Collégial/Universitaire 2026',
    'https://www.fedhaltero.qc.ca/Uploads/R____sultats_Champ._____tudiants_FHQ_02_05_2026.pdf',
    'd8a4262b330b6f784e0a436235561f37006e5b4e6e349c42b08ce4507f52b491',
  ),
  edition(
    '2026-05-17',
    '2026 Canadian Senior Championships',
    ONTARIO_SENIORS,
    'd9e1dcc9fec26d6e5dba385d659f4ebc52ba6d188e380f48e7e3972f93f16831',
    '55f4143d394bfaad2d58b15f5dfdf84e561d47fc5fd154a64a92520ad8062a8a',
  ),
  edition(
    '2026-06-21',
    '2026 Canadian Masters Championships',
    'https://masters2026.drivenmidland.ca/',
    '11ad257e732c0ac7c84fcc44c4ad2398803b2f3b551f7c2761ba7b09c20e3ea0',
    'e8223a052bbd5cb41c24019d327b93c471d64c945f18ded7e50cee3910b37df1',
    'f1e266337ebcb9c4cd0d759769cba45f520027342498b8fd0117876ae11f39fe',
  ),
  edition(
    '2026-08-15',
    '2026 Ogopogo Weightlifting Championship',
    'https://bcweightlifting.ca/event/2026-ogopogo-championships',
    '61cb2d3decf7befd9d9993f571866f681499d451c339f637769a72c3598b43ec',
  ),
  edition(
    '2026-10-03',
    '2026 Chalk ‘n Awe',
    'https://www.saskweightlifting.com/upcoming-events/chalk-n-awe-6pw6a',
    '5746ff2e4a5a91ba2fc2180e81b9bf946771f1a40451b42b8b1f52e33840dd93',
  ),
  edition(
    '2026-10-04',
    '2026 Island Invitational',
    'https://bcweightlifting.ca/event/2026-island-invitational',
    'c8408c7e39d5e107cf1bec42a52d5a6b13f6a51b0e5831754d9fe8b83ac02b91',
    '9284bdecdcb7e8e2c9fc91cafdc7ecfe4c909b713b3200ce70ec3a5e8b9ad00f',
  ),
  edition(
    '2026-11-21',
    'Championnat Maîtres du Québec 2026',
    'https://www.fedhaltero.qc.ca/details-events?id=ZkZ4R3RRM3FGNXBqQUlkeGo3Y0xWQT09',
    '87a26da01126ccd3dc50d9b0f6149db733e9e4d87330b10da445fd8ca84d5c0e',
  ),
];

export type Edition = Pick<DatedEdition, 'title' | 'date' | 'hashes'>;

const editionsByHash = new Map<string, Edition>();
const editionsByMeet = new Map<string, Edition>();
const meetKey = (title: string, date: string) => JSON.stringify([date, title]);
export const publishedEdition = (title: string, date: string) => editionsByMeet.get(meetKey(title, date));

function register(entry: Edition) {
  const previousMeet = publishedEdition(entry.title, entry.date);
  if (previousMeet && previousMeet !== entry) throw new Error('ambiguous Canadian competition metadata');
  editionsByMeet.set(meetKey(entry.title, entry.date), entry);
  for (const hash of entry.hashes) {
    const previous = editionsByHash.get(hash);
    if (previous && previous !== entry) throw new Error('ambiguous Canadian result book section');
    editionsByHash.set(hash, entry);
  }
}

function addParts(hash: string, parts: Iterable<{ title: string; date: string | null; suffix: string; equivalentHashes?: string[] }>) {
  for (const { title, date, suffix, equivalentHashes = [] } of parts) {
    if (!date) continue;
    const section = hash + suffix;
    const entry = publishedEdition(title, date) ?? editionsByHash.get(section) ?? { title, date, hashes: [] };
    if (entry.date !== date || entry.title !== title) throw new Error('conflicting Canadian competition metadata');
    for (const member of [section, ...equivalentHashes]) if (!entry.hashes.includes(member)) entry.hashes.push(member);
    register(entry);
  }
}

for (const entry of WCH_EDITIONS) register(entry);
for (const { title, date, hash, url } of REGIONAL_BOOKS) {
  if (publishedEdition(title, date)) addParts(hash, [{ title, date, suffix: '' }]);
  else register(edition(date, title, url, hash));
}
for (const [hash, parts] of WCH_BOOKS) addParts(hash, parts);
addParts(ALBERTA_WORKBOOK, ALBERTA_SHEETS.values());

export const verifiedEdition = (hash: string) => editionsByHash.get(hash);
