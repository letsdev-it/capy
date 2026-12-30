import { linkTo } from './links';

it('gives addresses only when others can open them', () => {
  expect(linkTo('https://dev.example.org/')('task', 'a b')).toBe(
    'https://dev.example.org/capy?tab=tasks&task=a+b',
  );
  expect(linkTo('https://dev.example.org/')('goal', 'a b')).toBe(
    'https://dev.example.org/capy?tab=goals&goal=a+b',
  );
  expect(linkTo('http://localhost:3000')('goal', 'n')).toBeUndefined();
  expect(linkTo(undefined)('goal', 'n')).toBeUndefined();
});
