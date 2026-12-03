// Frivillige øvelser. Eleven bygger selv, og de trin, der kan genkendes på modellen, får et flueben.
const near = (value, goal) => Math.abs(value - goal) < .6;
const sized = (ctx, kind, size, mode = 'solid') => ctx.parts.some(part =>
  part.kind === kind && part.mode === mode && size.every((goal, i) => goal === null || near(part.size[i], goal)));
const hasCut = ctx => ctx.count('group') > 0 && !ctx.parts.some(part => part.mode === 'hole');
const sendToQueue = (title, check) => ({
  title,
  text: 'Klik på Send til printkøen øverst. Hvis du bliver bedt om et navn, så skriv det og vælg Videre. Vælg en farve eller Vælg for mig, og klik på Send til printkøen igen. Vent på kvitteringen.',
  target: '#send-print',
  check,
});

export const BOWL_PROFILE = [[0, 0], [20, 0], [30, 20], [25, 20], [15, 5], [0, 5]];
export const ARCH_SKETCH = {
  type: 'points', height: 3, closed: false,
  vertices: [
    {point: [10, 10], bend: null},
    {point: [50, 10], bend: null},
    {point: [50, 30], bend: null},
    {point: [10, 30], bend: [30, 50]},
  ],
};
export const FREEHAND_H = {
  height: 3, width: 3,
  traces: [
    [[20, 15], [20, 45]],
    [[44, 15], [44, 45]],
    [[20, 30], [44, 30]],
  ],
};
const coordinate = ([x, y]) => `(${x}, ${y})`;
const sequence = points => points.map(coordinate).join(' → ');
const bowlPoints = sequence(BOWL_PROFILE);
const archBase = sequence(ARCH_SKETCH.vertices.slice(0, -1).map(vertex => vertex.point));
const archTop = ARCH_SKETCH.vertices.at(-1);
const archClicks = `Linje: ${archBase}. Bue: først ${coordinate(archTop.bend)}, så ${coordinate(archTop.point)}.`;

function isBowlProfile({generator, mode}) {
  const settings = generator?.kind === 'sketch' && generator.settings;
  if (mode !== 'solid' || settings?.type !== 'revolve' || settings.degrees !== 360) return false;
  const vertices = settings.closed ? settings.vertices.slice(0, -1) : settings.vertices;
  return vertices.length === BOWL_PROFILE.length && vertices.every(({point}, index) =>
    BOWL_PROFILE[index].every((coordinate, axis) => near(point[axis], coordinate)));
}

function isArchedSign({generator, mode}) {
  const settings = generator?.kind === 'sketch' && generator.settings;
  if (mode !== 'solid' || settings?.type !== ARCH_SKETCH.type || !near(settings.height, ARCH_SKETCH.height)) return false;
  if (settings.closed && settings.vertices.at(-1).bend) return false;
  const vertices = settings.closed ? settings.vertices.slice(0, -1) : settings.vertices;
  const matches = (point, goal) => goal ? point && goal.every((value, axis) => near(point[axis], value)) : point === null;
  return vertices.length === ARCH_SKETCH.vertices.length && vertices.every(({point, bend}, index) => {
    const goal = ARCH_SKETCH.vertices[index];
    return matches(point, goal.point) && matches(bend, goal.bend);
  });
}

export const GUIDES = [
  {
    id: 'drej-skaal', title: 'Drej en skål', minutes: 5, demo: true,
    intro: 'Tegn skålens profil, og drej den en hel omgang om aksen.',
    steps: [
      {
        title: 'Tegn og drej skålens profil',
        text: `Åbn Drej profil om akse, og vælg Linje. Klik punkterne i rækkefølge: ${bowlPoints}. Det første tal er afstanden fra aksen, det andet er højden. Behold 360°, og vælg Sæt på pladen.`,
        target: '#revolve-open',
        sketch: {type: 'revolve', hint: `Klik punkterne (afstand fra aksen, højde): ${bowlPoints}.`},
        done: ctx => ctx.parts.some(isBowlProfile),
      },
      sendToQueue('Send din skål til print', 'Er skålen åben foroven og lukket i bunden?'),
    ],
  },
  {
    id: 'bue-skilt', title: 'Tegn et buet skilt', minutes: 5, demo: true,
    intro: 'Tegn skiltets lige sider, og rund toppen af med en bue.',
    steps: [
      {
        title: 'Tegn skiltet med linjer og en bue',
        text: `Åbn Tegn en figur. ${archClicks} Behold figurens højde på ${ARCH_SKETCH.height} mm, og vælg Sæt på pladen.`,
        target: '#draw-shape-open',
        sketch: {type: 'draw', hint: archClicks},
        done: ctx => ctx.parts.some(isArchedSign),
        nudge: ctx => ctx.parts.some(({generator}) => generator?.kind === 'sketch' && generator.settings.type === 'points'
          && generator.settings.vertices.every(({bend}) => bend === null))
          ? 'Er toppen kantet? Vælg Bue efter de tre første punkter, når du tegner skiltet. Tryk Næste igen for at gå videre.'
          : '',
      },
      sendToQueue('Send dit skilt til print', 'Kan du se en rund top og en lige bund?'),
    ],
  },
  {
    id: 'frihaand-h', title: 'Tegn et H i frihånd', minutes: 5, demo: true,
    intro: 'Tegn et bogstav af tre streger, og øv dig i at fjerne en ekstra streg.',
    steps: [
      {
        title: 'Tegn og ret bogstavet',
        text: 'Åbn Tegn en figur, og vælg Frihånd og Streg. Træk to lodrette streger og én på tværs. Er der en ekstra streg, så brug Vælg streg og Fjern streg. Vælg Sæt på pladen.',
        target: '#draw-shape-open',
        sketch: {
          type: 'draw',
          hint: 'Vælg Frihånd og Streg. Tegn et H af tre streger.',
          freehand: 'Tegn to lodrette streger og én på tværs. Slip musen mellem hver streg.',
          traceGoal: FREEHAND_H.traces.length,
        },
        check: 'Kan du se et H, hvor den tværgående streg binder de to sider sammen?',
      },
      sendToQueue('Send dit bogstav til print', 'Hænger alle tre streger sammen i én figur?'),
    ],
  },
  {
    id: 'navneskilt', title: 'Navneskilt med hul', minutes: 10, demo: true,
    intro: 'Lav en brik med dit navn og et hul til en nøglering.',
    steps: [
      {title: 'Lav brikken', text: 'Klik på Kasse under Grundformer. Kassen lander på pladen.', target: '[data-add="box"]:not([data-mode])', done: ctx => ctx.count('box') > 0},
      {title: 'Giv brikken længde', text: 'Find Mål i mm ved den valgte kasse. Skriv 70 i Længde, og tryk Enter.', hint: 'På selve modellen kan du også klikke på en hvid firkant. Så kommer målene L, B og H frem.', target: '[data-size="0"]', done: ctx => sized(ctx, 'box', [70, null, null])},
      {title: 'Gør brikken smal', text: 'Skriv 26 i Bredde, og tryk Enter.', target: '[data-size="1"]', done: ctx => sized(ctx, 'box', [70, 26, null])},
      {title: 'Gør brikken flad', text: 'Skriv 4 i Højde, og tryk Enter. Nu har du en plade til navnet.', target: '[data-size="2"]', done: ctx => sized(ctx, 'box', [70, 26, 4])},
      {title: 'Sæt tekst på brikken', text: 'Lad brikken være valgt. Rul ned i Former, og klik på Tekst. Der kommer bogstaver oven på brikken.', target: '[data-add="text"]', done: ctx => ctx.count('text') > 0},
      {title: 'Skriv dit navn', text: 'Erstat ordet i feltet Din tekst med dit navn, og tryk Enter. Klik på Tilpas tekst, hvis navnet går ud over kanten.', target: '#text-value', check: 'Kan du læse hele navnet på brikken?'},
      {title: 'Lav hul til ringen', text: 'Lad navnet være valgt. Rul ned til Tilføj hul i Former, og klik på Rundt hul.', target: '[data-add="cylinder"][data-mode="hole"]', done: ctx => ctx.count('cylinder', 'hole') > 0},
      {title: 'Gør hullet 6 mm bredt', text: 'Skriv 6 i Diameter (Ø) under Mål i mm, og tryk Enter.', target: '#diameter', done: ctx => sized(ctx, 'cylinder', [6, 6, null], 'hole')},
      {title: 'Læg hullet i en ende', text: 'Klik på Læg til venstre ved hullet. Dækker navnet stedet, hedder knappen Tilpas navn og læg hul til venstre.', target: '#badge-hole-panel button:first-child', check: 'Er der plads mellem bogstaverne, hullet og kanten?'},
      {title: 'Skær hullet ud', text: 'Klik på Skær hullet ud over pladen. Nu kan du se gennem brikken.', target: '#cut-holes', done: hasCut},
      sendToQueue('Send dit navneskilt til print'),
    ],
  },
  {
    id: 'terning', title: 'Terning med hul', minutes: 5, demo: true,
    intro: 'Lav en terning med et rundt hul gennem midten.',
    steps: [
      {title: 'Lav terningen', text: 'Klik på Kasse under Grundformer. Den er lige lang, bred og høj.', target: '[data-add="box"]:not([data-mode])', done: ctx => ctx.count('box') > 0},
      {title: 'Sæt hullet i midten', text: 'Lad kassen være valgt. Rul ned til Tilføj hul i Former, og klik på Rundt hul. Det lander midt i kassen.', target: '[data-add="cylinder"][data-mode="hole"]', done: ctx => ctx.count('cylinder', 'hole') > 0},
      {title: 'Vælg hullets størrelse', text: 'Skriv 8 i Diameter (Ø) under Mål i mm, og tryk Enter. Det giver et hul på 8 mm tværs over.', target: '#diameter', done: ctx => sized(ctx, 'cylinder', [8, 8, null], 'hole')},
      {title: 'Se terningen ovenfra', text: 'Åbn Vinkler under pladen, og vælg Ovenfra. Find den stribede cirkel midt på terningen.', target: '#camera-more > summary'},
      {title: 'Skær hullet ud', text: 'Klik på Skær hullet ud over pladen. Kig gennem hullet ned på gitteret.', target: '#cut-holes', done: hasCut},
      sendToQueue('Send din terning til print'),
    ],
  },
  {
    id: 'snemand', title: 'Snemand', minutes: 10, demo: true,
    intro: 'Stabl tre snebolde, og giv snemanden en næse og en hat.',
    steps: [
      {title: 'Lav den nederste snebold', text: 'Klik på Kugle under Grundformer. Skriv 30 i Længde under Mål i mm, og tryk Enter. Hele kuglen vokser.', target: '[data-add="sphere"]', done: ctx => sized(ctx, 'sphere', [30, 30, 30])},
      {title: 'Lav kroppen', text: 'Klik på Kugle igen. Den nye kugle er allerede 20 mm bred.', target: '[data-add="sphere"]', done: ctx => ctx.count('sphere') >= 2 && sized(ctx, 'sphere', [20, 20, 20])},
      {title: 'Lav hovedet', text: 'Klik på Kugle en tredje gang. Skriv 14 i Længde, og tryk Enter.', target: '[data-add="sphere"]', done: ctx => ctx.count('sphere') >= 3 && sized(ctx, 'sphere', [14, 14, 14])},
      {title: 'Stabl sneboldene', text: 'Klik på Vælg alle over pladen. Klik så på Sæt midt på, knappen med tre kugler. Den største snebold bliver nederst.', target: '#select-all'},
      {title: 'Giv sneboldene farve', text: 'Lad alle tre kugler være valgt. Klik på den hvide cirkel under Farve.', target: '#color-row [aria-label="Hvid"]'},
      {title: 'Sæt næsen på', text: 'Åbn Vinkler, og vælg Forfra. Træk Kegle fra Former hen til midten af den mindste snebold, og slip.', hint: 'Klik på Vis model, hvis hovedet er svært at ramme.', target: '[data-add="cone"]', check: 'Står der »sat på siden af Kugle« under pladen?'},
      {title: 'Sæt hatten på', text: 'Åbn Vinkler, og vælg Ovenfra. Træk endnu en Kegle ind i midten af hovedet. Vælg en farve til hatten under Farve.', target: '[data-add="cone"]', check: 'Havner hatten på pladen, så klik på Fortryd og prøv igen.'},
      sendToQueue('Send din snemand til print'),
    ],
  },
  {
    id: 'spillebrik', title: 'Spillebrik', minutes: 5, demo: true,
    intro: 'Byg en brik til et brætspil med en flad fod og et rundt hoved.',
    steps: [
      {title: 'Lav foden', text: 'Klik på Cylinder under Grundformer. Den runde bund bliver brikkens fod.', target: '[data-add="cylinder"]:not([data-mode]):not([data-sides])', done: ctx => ctx.count('cylinder') > 0},
      {title: 'Gør foden flad', text: 'Skriv 5 i Højde under Mål i mm, og tryk Enter.', target: '[data-size="2"]', done: ctx => sized(ctx, 'cylinder', [null, null, 5])},
      {title: 'Lav kroppen', text: 'Klik på Kegle. Skriv 16 i Længde, og tryk Enter. Lad keglen stå ved siden af foden indtil videre.', target: '[data-add="cone"]', done: ctx => sized(ctx, 'cone', [16, 16, null])},
      {title: 'Lav hovedet', text: 'Klik på Kugle. Skriv 12 i Længde, og tryk Enter.', target: '[data-add="sphere"]', done: ctx => sized(ctx, 'sphere', [12, 12, 12])},
      {title: 'Sæt brikken sammen', text: 'Klik på Vælg alle over pladen. Klik så på Sæt midt på, knappen med tre kugler. Nu står hovedet øverst.', target: '#select-all'},
      {title: 'Giv brikken en farve', text: 'Lad alle tre dele være valgt. Klik på din yndlingsfarve under Farve.', target: '#color-row'},
      sendToQueue('Send din spillebrik til print', 'Står brikken på sin flade fod?'),
    ],
  },
];
