// The sample workspace: an invented company that builds canoes, with enough in it to show what NotedEh does. Everything in
// here, also the people, the numbers and the pictures, is made up. Dates count from the day on which it is made.
import type pg from 'pg';
import { block, bold, bullet, callout, code, columns, day, diagram, h1, h2, h3, link, math, mention, numbered, para, quote, startKit, styled, table, tabs, todo, toggle, who, type NewPerson } from './kit.ts';

export const WORKSPACE = 'Quillfeather Canoes';
export const PEOPLE: NewPerson[] = [
  { name: 'Mara Lindqvist', email: 'mara@example.com', role: 'super', bio: 'Started Quillfeather in a rented garage. Ask me about anything that has no owner yet.', timezone: 'America/Halifax' },
  { name: 'Theo Okafor', email: 'theo@example.com', role: 'admin', bio: 'Runs the workshop. Cedar, canvas and coffee.', timezone: 'America/Halifax' },
  { name: 'Ines Duarte', email: 'ines@example.com', role: 'member', bio: 'Orders, customers and the shop. Mornings are best.', timezone: 'America/Halifax' },
  { name: 'Sam Kowalski', email: 'sam@example.com', role: 'member', bio: 'Builds hulls and leads the summer trips.', timezone: 'America/Halifax' },
  { name: 'Priya Raman', email: 'priya@example.com', role: 'member', bio: 'Accounts, payroll and suppliers.', timezone: 'America/Toronto' },
  { name: 'Jonah Beck', email: 'jonah@example.org', role: 'external', bio: 'Photographer. Here for the spring catalogue.', timezone: 'Europe/Berlin' },
];

/** Fills a NotedEh that was never used. Everyone can sign in with `password`, or nobody when there is none. */
export async function fillSample(pool: pg.Pool, password: string | null): Promise<void> {
  if ((await pool.query('SELECT 1 FROM users UNION ALL SELECT 1 FROM workspace UNION ALL SELECT 1 FROM pages LIMIT 1')).rowCount) throw new Error('This NotedEh is in use already. The sample workspace only goes into an empty one.');
  const kit = await startKit(pool, WORKSPACE, PEOPLE, password);
  const { page, write, database, file, comment, answer, send } = kit;
  const [mara, theo, ines, sam, priya, jonah] = kit.crew;
  const today = new Date();
  const on = (days: number) => new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + days)).toISOString().slice(0, 10);

  await send(mara, 'PUT', '/api/look', { color: '#1f6f5c', sidebar: false });
  const { id: workshop } = await send(mara, 'POST', '/api/groups', { name: 'Workshop', people: [theo.id, sam.id] });
  const { id: office } = await send(mara, 'POST', '/api/groups', { name: 'Office', people: [mara.id, ines.id, priya.id] });

  // --- The pages, first without their text, so that they can lead to each other ---
  const welcome = await page(mara, { title: 'Welcome to Quillfeather', icon: '🛶', wide: true }, 74);
  const handbook = await page(mara, { title: 'Handbook', icon: '📗' }, 74);
  const work = await page(mara, { title: 'How we work', icon: '🧭', in: handbook }, 73);
  const timeOff = await page(priya, { title: 'Time off', icon: '🌤️', in: handbook }, 70);
  const firstWeek = await page(ines, { title: 'Your first week', icon: '👋', in: handbook }, 66);
  const safety = await page(theo, { title: 'Safety in the workshop', icon: '🦺', in: handbook }, 64);
  const everything = await page(ines, { title: 'Everything a page can hold', icon: '🧰' }, 40);
  const notes = await page(ines, { title: 'Meeting notes', icon: '📝' }, 60);
  const season = await page(sam, { title: 'Summer trips', icon: '🏕️' }, 33);
  const catalogue = await page(ines, { title: 'Spring catalogue', icon: '📷' }, 21);
  const pay = await page(priya, { title: 'Pay and budget', icon: '🔒' }, 50);

  // --- Databases ---
  const customers = await database(ines, { title: 'Customers', icon: '🤝' }, {
    Kind: { type: 'select', choices: { Shop: 'blue', Rental: 'green', 'Summer camp': 'orange', Person: 'gray' } },
    Place: { type: 'text' }, Since: { type: 'date' }, Website: { type: 'link' },
  }, [
    { name: 'All', type: 'table', widths: { title: 230 } }, { name: 'By kind', type: 'board', groupBy: 'Kind', hidden: ['Since'] }, { name: 'Newest first', type: 'list', sorts: [['Since', 'desc']] },
  ], 70);
  const [harbour, camp, northshore, lakeside, verne] = [
    await customers.add(ines, 'Harbour Paddle Rentals', '⚓', { Kind: 'Rental', Place: 'Lunenburg', Since: on(-820), Website: 'https://example.com/harbour' }),
    await customers.add(ines, 'Camp Tamarack', '🏕️', { Kind: 'Summer camp', Place: 'Huntsville', Since: on(-410), Website: 'https://example.com/tamarack' }),
    await customers.add(ines, 'Northshore Outfitters', '🧭', { Kind: 'Shop', Place: 'Thunder Bay', Since: on(-300) }),
    await customers.add(ines, 'Lakeside Cottages', '🏡', { Kind: 'Rental', Place: 'Kenora', Since: on(-120), Website: 'https://example.com/lakeside' }),
    await customers.add(mara, 'Verne Sports', '', { Kind: 'Shop', Place: 'Montréal', Since: on(-12) }),
  ];
  await customers.add(ines, 'Ellis family', '', { Kind: 'Person', Place: 'Halifax', Since: on(-45) });

  const models = await database(sam, { title: 'Our canoes', icon: '🚣' }, {
    Length: { type: 'number' }, Weight: { type: 'number' }, Seats: { type: 'number' }, Price: { type: 'number' },
    'Good for': { type: 'multiselect', choices: { Lakes: 'blue', Rivers: 'green', Trips: 'orange', Fishing: 'yellow', 'One person': 'purple' } },
    Picture: { type: 'file' },
  }, [
    { name: 'Pictures', type: 'gallery', cover: 'Picture', hidden: ['Weight', 'Seats', 'Picture'] }, { name: 'Compare', type: 'table', hidden: ['Picture'], sorts: [['Length', 'desc']] },
  ], 62);
  const canoe = async (title: string, picture: string, cells: object, about: string, days: number) => {
    const id = await models.add(sam, title, '', { ...cells });
    const photo = await file(sam, id, `${picture}.webp`, `${title}.webp`);
    await models.change(sam, id, { Picture: [photo] });
    await write(sam, id, [para(about), h2('How it is built'), bullet('White cedar ribs and planks, bent over steam'), bullet('Canvas skin with four coats of paint'), bullet('Ash seats and gunwales, oiled by hand')], days);
    return { id, photo };
  };
  const heron = await canoe('Heron 16', 'heron', { Length: 4.9, Weight: 29, Seats: 2, Price: 4200, 'Good for': ['Lakes', 'Trips'] }, 'The one that most people start with. Steady enough to stand up in, quick enough for a long day.', 50);
  const loon = await canoe('Loon 14', 'loon', { Length: 4.3, Weight: 25, Seats: 2, Price: 3800, 'Good for': ['Lakes', 'Fishing'] }, 'Short, quiet and easy to turn. Fits on a small car.', 48);
  const otter = await canoe('Otter 18', 'otter', { Length: 5.5, Weight: 36, Seats: 3, Price: 5100, 'Good for': ['Rivers', 'Trips'] }, 'Three seats, or two and everything you need for two weeks.', 47);
  await canoe('Plover 12', 'plover', { Length: 3.6, Weight: 18, Seats: 1, Price: 3300, 'Good for': ['One person', 'Lakes'] }, 'Eighteen kilos. Carry it to the lake that nobody else walks to.', 44);

  const projects = await database(mara, { title: 'Projects', icon: '🎯' }, {
    Status: { type: 'select', choices: { Idea: 'gray', Planned: 'yellow', 'In progress': 'blue', Done: 'green' } },
    Lead: { type: 'person' }, Due: { type: 'date' }, Budget: { type: 'number' }, Customer: { type: 'reference', to: customers.id, backName: 'Projects' },
  }, [
    { name: 'Board', type: 'board', groupBy: 'Status' }, { name: 'All projects', type: 'table', sorts: [['Due', 'asc']], widths: { title: 260 } }, { name: 'Due dates', type: 'calendar', dateBy: 'Due' },
  ], 58);
  const [fleet, rental, shopSite, steam, tripsProject] = [
    await projects.add(mara, 'Eight canoes for Camp Tamarack', '🏕️', { Status: 'In progress', Lead: [theo.id], Due: on(24), Budget: 31000, Customer: [camp] }),
    await projects.add(mara, 'Repair the rental fleet', '🔧', { Status: 'In progress', Lead: [sam.id], Due: on(9), Budget: 5400, Customer: [harbour, lakeside] }),
    await projects.add(ines, 'Spring catalogue', '📷', { Status: 'In progress', Lead: [ines.id], Due: on(16), Budget: 2800 }),
    await projects.add(theo, 'New steam box', '♨️', { Status: 'Planned', Lead: [theo.id], Due: on(38), Budget: 1900 }),
    await projects.add(sam, 'Summer trips', '🌲', { Status: 'Planned', Lead: [sam.id], Due: on(61), Budget: 7500 }),
  ];
  await projects.add(mara, 'Canoes for shops in Quebec', '🗺️', { Status: 'Idea', Lead: [mara.id], Customer: [verne] });
  const booth = await projects.add(ines, 'Boat show booth', '🎪', { Status: 'Done', Lead: [ines.id], Due: on(-19), Budget: 3600, Customer: [northshore] });
  await write(theo, fleet, [
    para(['Eight ', mention(heron.id), ' in camp green, ready before the season starts. ', who(sam), ' does the hulls and I do the paint.']),
    callout('warning', ['The canvas supplier closes for two weeks from ', day(on(12)), '. Order before that.']),
    h2('What the camp asked for'), todo('Camp logo on both sides', true), todo('Numbers 1 to 8, large enough to read from the shore', true), todo('Extra coat of varnish inside'), todo('Delivery on one trailer'),
    h2('How far along'), table([['Canoe', 'Hull', 'Canvas', 'Paint'], ['1 to 3', 'Done', 'Done', 'Done'], ['4 and 5', 'Done', 'Done', 'This week'], ['6 to 8', 'Done', 'Waiting', '']]),
  ], 3);
  await write(sam, rental, [para('Eleven canoes came back from last season. Four need new canvas, the rest only paint and seats.'), h2('Order of work'), numbered('Look over all of them and write down what is broken'), numbered('Canvas first, because it has to dry'), numbered('Seats and gunwales'), numbered('Paint')], 6);

  const tasks = await database(mara, { title: 'Tasks', icon: '✅' }, {
    Status: { type: 'select', choices: { 'To do': 'gray', Doing: 'blue', Waiting: 'orange', Done: 'green' } },
    Who: { type: 'person' }, Due: { type: 'date' }, Project: { type: 'reference', to: projects.id, backName: 'Tasks' }, Urgent: { type: 'checkbox' },
  }, [
    { name: 'Board', type: 'board', groupBy: 'Status' }, { name: 'Calendar', type: 'calendar', dateBy: 'Due' }, { name: 'Open tasks', type: 'table', filters: [['Status', 'not', 'Done']], sorts: [['Due', 'asc']], widths: { title: 280 } },
    { name: 'Urgent', type: 'list', filters: [['Urgent', 'yes'], ['Status', 'not', 'Done']] },
  ], 57);
  const jobs: [string, string, typeof mara, number, string, boolean?][] = [
    ['Order canvas for canoes 6 to 8', 'To do', theo, 2, fleet, true], ['Paint canoes 4 and 5', 'Doing', theo, 4, fleet], ['Stencil for the camp logo', 'Done', ines, -6, fleet], ['Book the trailer', 'To do', ines, 18, fleet],
    ['Bend ribs for the last hull', 'Done', sam, -3, fleet], ['New canvas on four rentals', 'Doing', sam, 5, rental, true], ['Oil the seats', 'To do', sam, 8, rental], ['Agree on a price with Lakeside', 'Waiting', ines, 3, rental],
    ['Choose the cover photo', 'Waiting', ines, 6, shopSite], ['Write the page about the Plover', 'Doing', ines, 7, shopSite], ['Compare printers', 'Done', priya, -8, shopSite], ['Prices for next season', 'To do', priya, 11, shopSite, true],
    ['Measure the space for the steam box', 'To do', theo, 14, steam], ['Ask the fire inspector', 'To do', theo, 20, steam], ['Permit for the river trip', 'Waiting', sam, 13, tripsProject, true], ['First aid course', 'To do', sam, 27, tripsProject],
    ['Pack up the booth', 'Done', ines, -18, booth], ['Write to everyone who left a card', 'Done', ines, -14, booth],
  ];
  for (const [title, status, person, due, project, urgent] of jobs) await tasks.add(status === 'Done' ? person : mara, title, '', { Status: status, Who: [person.id], Due: on(due), Project: [project], ...(urgent && { Urgent: true }) });
  const price = await tasks.add(ines, 'Check the numbers in the camp contract', '', { Status: 'To do', Who: [mara.id], Due: on(1), Project: [fleet], Urgent: true });
  await write(ines, price, [para([who(mara), ' the contract says ', bold('$31,000'), ', and I get to $30,400 with the discount we promised. Which one is right?'])], 1);

  // --- The first page, and the handbook ---
  await write(mara, welcome, [
    para(['We build cedar canoes by hand, repair the ones that come back, and take people out on the water in summer. This is where we keep everything that is not made of wood.']),
    columns(
      [h2('Start here'), bullet(mention(firstWeek)), bullet(mention(work)), bullet(mention(safety)), bullet(mention(timeOff))],
      [h2('Every day'), bullet(mention(tasks.id)), bullet(mention(projects.id)), bullet(mention(customers.id)), bullet(mention(notes))],
    ),
    callout('info', [bold('This is a sample. '), 'Quillfeather, its people and its customers are invented, so change whatever you like. Type ', styled('/', { code: true }), ' on an empty line to see what a page can hold.']),
    h2('What is due'), block('database', { databaseId: tasks.id, viewId: tasks.views['Open tasks'] }),
    h2('What we make'), block('database', { databaseId: models.id, viewId: models.views.Pictures }),
  ], 4);
  await write(mara, handbook, [para('How things are done here, written down once so that nobody has to ask twice. If something is wrong, fix it. That is what the history is for.'), ...[work, timeOff, firstWeek, safety].map((pageId) => block('pageLink', { pageId }))], 60);
  const principles = await page(mara, { title: '', in: work, kind: 'synced' }, 73);
  await write(mara, principles, [quote('Slow is smooth, and smooth is dry.')], 73);
  await write(mara, work, [h2('What matters to us'), block('synced', { pageId: principles }), numbered([bold('The boat decides. '), 'A canoe is finished when it is right, not when it is Friday.']), numbered([bold('Say it early. '), 'A late delivery is a phone call. A surprise is a lost customer.']), numbered([bold('Write it down. '), 'If two people asked, it belongs in the ', mention(handbook), '.'])], 71);
  await write(mara, work, [
    h2('What matters to us'), block('synced', { pageId: principles }),
    numbered([bold('The boat decides. '), 'A canoe is finished when it is right, not when it is Friday.']), numbered([bold('Say it early. '), 'A late delivery is a phone call. A surprise is a lost customer.']), numbered([bold('Write it down. '), 'If two people asked, it belongs in the ', mention(handbook), '.']),
    h2('Our week'),
    table([['', 'Morning', 'Afternoon'], [[bold('Monday')], 'Meeting at 9, then hulls', 'Hulls'], [[bold('Tuesday to Thursday')], 'Workshop', 'Workshop, shop open until 6'], [[bold('Friday')], 'Paint and varnish', 'Clean up, home at 3']], [190, null, null]),
  ], 41);
  await write(theo, work, [
    h2('What matters to us'), block('synced', { pageId: principles }),
    numbered([bold('The boat decides. '), 'A canoe is finished when it is right, not when it is Friday.']), numbered([bold('Say it early. '), 'A late delivery is a phone call. A surprise is a lost customer.']), numbered([bold('Write it down. '), 'If two people asked, it belongs in the ', mention(handbook), '.']),
    h2('Our week'),
    table([['', 'Morning', 'Afternoon'], [[bold('Monday')], 'Meeting at 9, then hulls', 'Hulls'], [[bold('Tuesday to Thursday')], 'Workshop', 'Workshop, shop open until 6'], [[bold('Friday')], 'Paint and varnish', 'Clean up, home at 3']], [190, null, null]),
    h2('From an order to the water'),
    diagram('flowchart LR\n  A[Order] --> B[Steam and bend ribs]\n  B --> C[Planks]\n  C --> D[Canvas]\n  D --> E{Dry?}\n  E -- not yet --> D\n  E -- yes --> F[Paint and varnish]\n  F --> G[Test on the lake]'),
  ], 9);
  await write(priya, timeOff, [
    para('Everyone has 25 days a year, plus public holidays. Take them.'), h2('How to take days off'), numbered(['Tell ', who(priya), ' at least two weeks ahead, or two months for July and August']), numbered('Put it in the shared calendar'), numbered('Go'),
    callout('important', 'In May and June at least two people have to be in the workshop. If that does not work out, talk to each other first.'),
    toggle('What if I am sick?', [para('Write to anyone, in any way, before 9 if you can. You do not need a note for the first five days.')]), toggle('Can I take days with me into next year?', [para('Up to five, until the end of March.')]),
  ], 34);
  await write(ines, firstWeek, [
    para('Welcome! Nobody expects you to build a canoe this week.'),
    tabs({
      'Day 1': [todo('Coffee, keys and a tour of the workshop'), todo(['Read ', mention(safety)]), todo('Pick your apron')],
      'Day 2 and 3': [todo('Bend your first rib with Theo'), todo('Sit next to Ines in the shop for an afternoon'), todo(['Look through ', mention(models.id)])],
      'Day 4 and 5': [todo('Take a canoe out on the lake'), todo('Tell us what confused you, and fix the page about it')],
    }),
    h2('Who to ask'), table([['About', 'Ask'], ['Wood, tools, paint', [who(theo)]], ['Orders and customers', [who(ines)]], ['Pay, days off', [who(priya)]], ['Everything else', [who(mara)]]], [240, null]),
  ], 12);
  await write(theo, safety, [
    callout('important', 'Nobody uses the steam box or the band saw alone in the building.'), h2('Always'), bullet('Safety glasses at every machine'), bullet('A mask when sanding, also for five minutes'), bullet('Long gloves at the steam box. It is 100 °C in there'),
    h2('Paint and varnish'), para('Open both doors, switch on the fan, and put rags into the metal bin with the lid. Rags with oil on them can start to burn by themselves.'),
    h2('When something happens'), numbered('Press the red button next to the door. It stops every machine'), numbered('Call 911 if someone is hurt'), numbered(['Tell ', who(theo), ' or ', who(mara), ', also when it was only close'])], 20);

  // --- Meetings ---
  const template = await page(ines, { title: 'Weekly meeting', icon: '🗓️', in: notes, template: true }, 59);
  await write(ines, template, [h2('Who is here'), bullet(''), h2('Since last week'), bullet(''), h2('To decide'), bullet(''), h2('Who does what'), todo('')], 59);
  const last = -((today.getDay() + 6) % 7);
  for (const [back, body] of [
    [14, [h2('Since last time'), bullet('The boat show brought in 41 cards and two orders'), bullet('First three canoes for the camp are painted'), h2('Decided'), bullet('No more orders for June'), h2('Who does what'), todo([who(ines), ' writes to everyone who left a card'], true), todo([who(sam), ' looks over the rental canoes'], true)]],
    [7, [h2('Since last time'), bullet('Four rental canoes need new canvas'), bullet('Jonah can take the photos for the catalogue'), h2('Decided'), bullet('The catalogue gets eight more pages'), h2('Who does what'), todo([who(priya), ' compares three printers'], true), todo([who(theo), ' measures the space for the steam box'])]],
    [0, [h2('Since last time'), bullet('All hulls for the camp are done'), bullet('Lakeside asks for a better price'), h2('To decide'), bullet('Do we take on someone for the summer?'), h2('Who does what'), todo([who(theo), ' orders canvas before the supplier closes']), todo([who(mara), ' talks to Lakeside']), todo([who(sam), ' asks about the permit'])]],
  ] as const) {
    const at = on(last - back);
    const meeting = await page(ines, { title: `Weekly meeting, ${at}`, icon: '🗓️', in: notes }, back - last + 0.2);
    await write(ines, meeting, [...body], back - last + 0.1);
  }
  await write(ines, notes, [para('One page for each meeting. New ones start from the template.')], 58);

  // --- Trips, the catalogue and what only some may see ---
  const map = await file(sam, season, 'trip.webp', 'Evening on the lake.webp');
  await write(sam, season, [
    block('image', { ...map, url: map.url, caption: 'Last August, a little after eight', previewWidth: 640 }),
    para('Three trips, eight people each. You bring clothes, we bring the rest.'),
    table([['Trip', 'Starts', 'Days', 'Price', 'Places left'], ['Quiet lakes', [day(on(168))], '3', '$420', '5'], ['Down the river', [day(on(182))], '5', '$680', '2'], ['For families', [day(on(196))], '2', '$260', '8']]),
    h2('What we still need'), todo('Permit for the river'), todo('Second first aid kit'), todo('Someone who can cook for ten', true),
    h2('How much food'), para(['For ', math('n'), ' people and ', math('d'), ' days we pack']), block('equation', {}, 'F = n \\cdot d \\cdot 0.9\\,\\text{kg} + 2\\,\\text{kg}'), para('The last two kilos are chocolate.'),
  ], 5);
  await write(ines, catalogue, [
    para(['Everything for the photo day with ', who(jonah), '. He is from outside, so he only sees this page and what is on it.']),
    h2('Photos we need'), todo(['The ', bold('Heron'), ' on the water, early in the morning']), todo('Hands bending a rib, with steam'), todo('All four canoes from above', true), todo('A portrait of each of us, at work'),
    h2('Ideas for the cover'), columns([block('image', { ...heron.photo, caption: 'Warm', previewWidth: 320 })], [block('image', { ...loon.photo, caption: 'Clear', previewWidth: 320 })], [block('image', { ...otter.photo, caption: 'Quiet', previewWidth: 320 })]),
    h2('When'), para(['Photo day is on ', day(on(5)), '. Rain date: ', day(on(7)), '. Everything goes to the printer on ', day(on(14)), '.']),
  ], 2);
  await send(ines, 'PUT', `/api/pages/${catalogue}/access`, { everyone: 'edit', people: [], groups: [] });
  await send(mara, 'PUT', `/api/pages/${catalogue}/access`, { everyone: 'edit', people: [{ id: jonah.id, level: 'edit' }], groups: [] });
  await write(priya, pay, [
    callout('info', ['Only the group ', bold('Office'), ' and admins can open this page. For everyone else it does not exist, also not in the search.']),
    h2('Pay by level'), table([['Level', 'From', 'To'], ['Learning', '$41,000', '$46,000'], ['Builder', '$52,000', '$63,000'], ['Lead', '$68,000', '$79,000']]), h2('This year so far'), table([['', 'Planned', 'Spent'], ['Wood and canvas', '$48,000', '$31,200'], ['Tools', '$9,000', '$4,350'], ['Boat show and catalogue', '$7,000', '$5,900']]),
  ], 15);
  await send(priya, 'PUT', `/api/pages/${pay}/access`, { everyone: 'none', people: [], groups: [{ id: office, level: 'edit' }] });
  const recipes = await page(theo, { title: 'Paint recipes', icon: '🎨' }, 45);
  await write(theo, recipes, [para('Our own colors. They stay in the workshop.'), table([['Color', 'Base', 'Added'], ['Camp green', 'Dark green, 4 parts', 'Black, 1 part'], ['Heron red', 'Signal red, 5 parts', 'Brown, 1 part'], ['Plover blue', 'Navy, 3 parts', 'White, 1 part']])], 30);
  await send(theo, 'PUT', `/api/pages/${recipes}/access`, { everyone: 'none', people: [], groups: [{ id: workshop, level: 'edit' }] });

  // --- One of each ---
  const [photo, leaflet, call, film] = [await file(ines, everything, 'loon.webp', 'Loon 14.webp'), await file(ines, everything, 'care-guide.pdf', 'Caring for your canoe.pdf'), await file(ines, everything, 'loon-call.mp3', 'Two notes.mp3'), await file(ines, everything, 'drift.webm', 'Drifting.webm')];
  await write(ines, everything, [
    para(['A page is made of blocks. Click anywhere and type, or type ', styled('/', { code: true }), ' to choose one. Drag them by the handle on their left.']), block('tableOfContents'),
    h1('Text'), para([bold('Bold'), ', ', styled('italic', { italic: true }), ', ', styled('underlined', { underline: true }), ', ', styled('crossed out', { strike: true }), ', ', styled('code', { code: true }), ', ', styled('colored', { textColor: 'green' }), ' and ', styled('marked', { backgroundColor: 'yellow' }), '. A ', link('link to a website', 'https://example.com'), ', a person: ', who(sam), ', a page: ', mention(handbook), ', a day: ', day(on(3)), ', and math: ', math('a^2 + b^2 = c^2'), '.']),
    quote('A quote, for things that others said better.'), h2('Lists'), bullet('With dots', [bullet('and inside each other')]), numbered('With numbers'), numbered('that count by themselves'), todo('With boxes to check', true), todo('for what is left to do'), toggle('That open and close', [para('This was hidden.')]),
    h2('Notes that stand out'), callout('info', 'Good to know.'), callout('warning', 'Take care here.'), callout('important', 'Do not miss this.'),
    h1('Tables, code and drawings'), table([['Wood', 'Used for', 'Weight'], ['White cedar', 'Ribs and planks', 'Light'], ['Ash', 'Seats and gunwales', 'Heavy']]),
    code('typescript', "// How many ribs does a canoe need?\nconst ribs = (length: number) => Math.round(length / 0.09);\nconsole.log(ribs(4.9)); // 54"), block('equation', {}, 'v = 1.34 \\sqrt{L}'), diagram('sequenceDiagram\n  Customer->>Ines: Can it be blue?\n  Ines->>Theo: Can it be blue?\n  Theo-->>Ines: It can be blue on Friday.\n  Ines-->>Customer: Yes!'),
    h1('Pictures and files'), columns([block('image', { ...photo, caption: 'A picture', previewWidth: 420 })], [para('Pictures can stand next to text, in as many columns as fit.'), para('Drop a file anywhere on the page to add it.')]),
    block('video', { ...film, caption: 'A film', previewWidth: 420 }), block('audio', { ...call, caption: 'A sound' }), block('pdf', { ...leaflet, height: 420 }), block('file', { ...leaflet, caption: 'The same as a download' }),
    h1('Putting things in order'), h3('Side by side'), columns([para('Left'), para('Columns can hold anything.')], [para('Right')]), h3('In tabs'), tabs({ One: [para('Only one is open at a time.')], Two: [para('This is the other one.')] }), block('divider'),
    h1('From elsewhere'), para(['A synced block shows the same text in several places. This one comes from ', mention(work), ':']), block('synced', { pageId: principles }), para('A page of its own:'), block('pageLink', { pageId: handbook }), para('Where this page is:'), block('breadcrumb'), para('A website as a card, and one inside the page:'),
    block('bookmark', { url: 'https://example.com', title: 'Example Domain', description: 'A website that is there to be an example.' }), block('embed', { url: 'https://www.openstreetmap.org/export/embed.html?bbox=-64.40%2C44.34%2C-64.24%2C44.42&layer=mapnik', height: 320 }),
    para('And a database, which can be on many pages at once:'), block('database', { databaseId: projects.id, viewId: projects.views.Board }),
  ], 8);

  // --- What people say to each other ---
  const discount = await comment(theo, fleet, `@[${mara.id}] can we say yes to nine? They asked this morning.`, 0.9);
  await answer(sam, discount, 'One more hull is about four days. I could start after the rentals.', 0.6);
  const cover = await comment(jonah, catalogue, `The light at the lake is best before 7. @[${ines.id}] could we start at 6?`, 1.6, 'early in the morning');
  await answer(ines, cover, 'I will bring coffee.', 1.4);
  const holiday = await comment(sam, timeOff, 'Does that also count for the week of the river trip?', 11, 'at least two people have to be in the workshop');
  await answer(priya, holiday, 'No, the trips are planned in already.', 10.5, { resolve: true });
  await comment(priya, season, `@[${mara.id}] the price for families is below what it costs us. Is that on purpose?`, 0.3, 'eight people each');

  // --- What is only for one person ---
  const draft = await page(mara, { title: 'Ideas for next year', icon: '💡', space: 'work' }, 13);
  await write(mara, draft, [para('Not ready to share. Pages in My work are only for me, until I move them to the workspace.'), bullet('A canoe that comes in two halves?'), bullet('Winter course: build your own paddle'), bullet('Ask Priya what a second van would cost')], 2);

  await kit.finish();
}
