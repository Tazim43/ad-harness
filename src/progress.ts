import type { Deps } from './deps.js';

// The intake says by itself what it is doing, at the better moment, so its requests are not here.
const DOING: Record<string, string> = {
  buyers: 'Thinking about who may buy this, and what may stop them.',
  review: 'Looking for weak points in the offer.',
  strategy: 'Planning the campaigns.',
  ads: 'Writing the ads. This can take a while.',
  captions: 'Writing the captions.',
  claims: 'Checking every claim.',
  'rewrite-ad': 'Fixing an ad that did not pass the checks.',
  'rewrite-caption': 'Fixing a caption that did not pass the checks.',
  'fix-image': 'Writing a better image prompt.',
};

/** Says before each request what is happening, so that the terminal does not look stuck. */
export function withProgress(deps: Deps): Deps {
  const { model, ui } = deps;
  return {
    ...deps,
    model: {
      name: model.name,
      generate: (req) => {
        const line = DOING[req.label];
        if (line) ui.say(line);
        return model.generate(req);
      },
    },
  };
}
