// Calls the owner dashboard may make. All read-only: the dashboard cannot change scores, config or evidence.
import { isAddress } from './vendor/protocol.mjs';
import { TIERS, WEIGHTS, STANDING, RESET, LICENSE, UNCONNECTED_CAP } from './credit.mjs';

const viewerOf = viewer => (viewer && isAddress(viewer) ? viewer : undefined);

export function dashboardApi(service) {
  return {
    overview: ({ viewer } = {}) => ({
      sources: service.sources(),
      addresses: service.addresses({ limit: 200, viewer: viewerOf(viewer) }),
      model: { tiers: TIERS, weights: WEIGHTS, standing: STANDING, reset: RESET, license: LICENSE, unconnectedCap: UNCONNECTED_CAP },
      config: {
        anchors: service.config.anchors ?? [], chainRpcUrl: service.config.chainRpcUrl ?? null,
        trustTracWhitelisted: service.config.trustTracWhitelisted !== false, topics: service.config.sources.gibJob.topics,
        resetEnabled: !!service.config.sources.reset?.enabled,
        mainnet: { enabled: !!service.config.mainnet?.enabled, rpc: service.sources().trac.mainnet.rpc },
        apiPort: service.config.api.port,
      },
      startedAt: service.startedAt,
    }),
    addresses: ({ viewer, limit = 200 } = {}) => service.addresses({ limit, viewer: viewerOf(viewer) }),
    score: ({ address, viewer } = {}) => service.score({ address, viewer: viewerOf(viewer) }),
    history: ({ address } = {}) => service.history({ address }),
    activity: ({ address } = {}) => service.activity({ address }),
    compare: async ({ addresses = [], viewer } = {}) => {
      if (!Array.isArray(addresses) || addresses.length > 6) throw new Error('Compare up to 6 addresses.');
      return Promise.all(addresses.filter(isAddress).map(address => service.score({ address, viewer: viewerOf(viewer) })));
    },
  };
}
