import { readFile } from 'node:fs/promises';
import { clientDownloadURL } from '@lumo/protocol/client-download';

export function registerDownloadRedirects(app, directory) {
  app.get('/downloads/:filename', async (request, reply) => {
    const path = '/downloads/' + request.params.filename;
    let redirects;
    try {
      redirects = JSON.parse(await readFile(directory + '/github-redirects.json', 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return reply.code(404).send();
      throw error;
    }
    const url = clientDownloadURL({ url: path, downloadUrl: redirects[path] });
    if (!url || url === path) return reply.code(404).send();
    return reply.redirect(url);
  });
}
