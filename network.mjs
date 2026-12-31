// Tells private addresses from public ones, so that a public site can't lead us to services on this computer or network.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const PRIVATE = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15],
]) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) PRIVATE.addSubnet(address, bits, 'ipv6');

function isPrivateAddress(address) {
  const version = isIP(address);
  if (!version) return false;
  return PRIVATE.check(address, version === 4 ? 'ipv4' : 'ipv6');
}

// Goes by the name or number alone, as found in URL.hostname.
export function isPrivateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  return isPrivateAddress(host) || /(^|\.)(localhost|local|internal|test|home\.arpa)$/.test(host);
}

// Also looks the name up, for servers with an ordinary name on a private network.
export async function leadsToPrivate(hostname) {
  if (isPrivateHost(hostname)) return true;
  try {
    return (await lookup(hostname, { all: true })).some(({ address }) => isPrivateAddress(address));
  } catch {
    return false; // Opening it will fail with a better message
  }
}
