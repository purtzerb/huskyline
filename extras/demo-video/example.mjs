/** What the video shows. Copy this file out of the skill, change it, and run: node record.mjs <copy> <folder> */

export const config = {
  // A server on this computer that runs the new code.
  base: 'http://localhost:3000',
  // The folder of the app, where Playwright is installed.
  project: '.',
  // Every page the video visits.
  warm: ['/', '/orders'],
  // Signs in before the recording. Leave it out when nobody has to. Never print what it holds.
  // signIn: async (session, {base}) => {
  //   const page = await session.newPage();
  //   await page.goto(`${base}/login`);
  //   await page.getByLabel('Email').fill('demo@example.com');
  //   await page.getByLabel('Password').fill(process.env.DEMO_PASSWORD);
  //   await page.getByRole('button', {name: 'Sign in'}).click();
  //   await page.waitForURL('**/orders');
  //   await page.close();
  // },
  // What has no place in the video: banners, a dev server's own button.
  hide: ['[data-banner]', 'nextjs-portal'],
  colorScheme: 'light',
  name: 'orders',
};

export default async ({page, go, chapter, step, clickOn, typeInto}) => {
  await chapter("What's new", ['Search in your orders', 'Late orders are marked']);

  await chapter('Search in your orders', ['Where: Orders, at the top', 'For: everybody who takes orders']);
  await step('Open Orders in the menu', [page.getByRole('link', {name: 'Orders'})], {then: () => clickOn(page.getByRole('link', {name: 'Orders'}))});
  const search = page.getByLabel('Search');
  await step('New: type part of a name or a number', [search], {during: () => typeInto(search, 'tomato')});
  await step('Only the orders that match stay in the list', [page.getByRole('table')]);

  await chapter('Late orders are marked', ['Where: the last column', 'Changed: it was a separate page']);
  await go('/orders');
  await step('An order past its day says "late" here', [page.getByText('late', {exact: true}).last()]);

  await chapter('Summary', ['Search: at the top of Orders', 'Late orders: marked in the list']);
};
