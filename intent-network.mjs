export const INTENT_NETWORKS = Object.freeze({
  devnet: { genesis: '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf', tag: 1, p2pkh: '1fc0' },
  testnet: { genesis: '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2', tag: 2, p2pkh: '0784' },
  mainnet: { genesis: '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323', tag: 3, p2pkh: '0684' },
});

export function intentNetwork(genesis) {
  return Object.keys(INTENT_NETWORKS).find(network => INTENT_NETWORKS[network].genesis === genesis);
}
