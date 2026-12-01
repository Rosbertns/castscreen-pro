import os from 'os';

/**
 * Obtiene todas las direcciones IPv4 válidas de la máquina local,
 * priorizando interfaces Wi-Fi y Ethernet físicas sobre adaptadores virtuales.
 */
export function getNetworkInterfaces() {
  let interfaces;
  try {
    interfaces = os.networkInterfaces();
  } catch (err) {
    if (err.code !== 'ERR_SYSTEM_ERROR') throw err;
    return [];
  }
  const validIps = [];

  const virtualPatterns = [
    /vEthernet/i,
    /WSL/i,
    /Virtual/i,
    /VMware/i,
    /Docker/i,
    /Hyper-V/i,
    /Loopback/i,
    /Bluetooth/i
  ];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;

    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const isVirtual = virtualPatterns.some((pattern) => pattern.test(name));
        const isWifi = /wi-?fi|wlan|wireless/i.test(name);
        const isEthernet = /ethernet|eth/i.test(name);

        validIps.push({
          name,
          address: addr.address,
          netmask: addr.netmask,
          mac: addr.mac,
          isWifi,
          isEthernet,
          isVirtual,
          priority: isWifi ? 1 : isEthernet && !isVirtual ? 2 : isVirtual ? 4 : 3
        });
      }
    }
  }

  // Ordenar por prioridad (Wi-Fi primero, luego Ethernet físico, luego otros)
  validIps.sort((a, b) => a.priority - b.priority);

  return validIps;
}

/**
 * Retorna la IP principal recomendada para transmitir en la red local.
 */
export function getPrimaryLocalIp() {
  const interfaces = getNetworkInterfaces();
  if (interfaces.length > 0) {
    return interfaces[0].address;
  }
  return '127.0.0.1';
}
