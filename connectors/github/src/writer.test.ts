import { GithubWriter } from './writer';

const setup = (state: 'open' | 'closed', status = 200) => {
  const calls: [string, string, unknown][] = [];
  const request = jest.fn(async (url: string, init: RequestInit) => {
    calls.push([
      init.method!,
      url.replace('https://api.github.com/repos/', ''),
      init.body && JSON.parse(init.body as string),
    ]);
    return { ok: status < 400, status, json: async () => ({ state }) };
  });
  const token = jest.fn(async () => 'secret');
  const writer = new GithubWriter(token, request as unknown as typeof fetch);
  return { writer, calls, token, request };
};

describe('GithubWriter', () => {
  it('says why before it closes an open pull request', async () => {
    const { writer, calls, token, request } = setup('open');
    await writer.closePullRequest('acme/api', 7, 'Restarted.');
    expect(calls).toEqual([
      ['GET', 'acme/api/pulls/7', undefined],
      ['POST', 'acme/api/issues/7/comments', { body: 'Restarted.' }],
      ['PATCH', 'acme/api/pulls/7', { state: 'closed' }],
    ]);
    expect(token).toHaveBeenCalledWith('acme/api');
    expect(request.mock.calls[0][1].headers).toMatchObject({
      Authorization: 'Bearer secret',
    });
  });

  it('leaves one that is already closed or merged as it is', async () => {
    const { writer, calls } = setup('closed');
    await writer.closePullRequest('acme/api', 7, 'Restarted.');
    expect(calls).toHaveLength(1);
  });

  it('fails without the token in the message', async () => {
    const { writer } = setup('open', 403);
    await expect(writer.comment('acme/api', 7, 'x')).rejects.toThrow(
      /^GitHub answered 403$/,
    );
    await expect(writer.comment('not a repo', 7, 'x')).rejects.toThrow(
      'Invalid GitHub repository',
    );
  });
});
