"""
Topology builder: converts raw UniFi API data into a graph structure
suitable for the D3.js force-directed diagram.

Node types: gateway | switch | ap | client_group | client
Link types: uplink | wireless | wired
"""

import time
from typing import Any


# ------------------------------------------------------------------
# Friendly model names
# ------------------------------------------------------------------

_MODEL_NAMES: dict[str, str] = {
    "UDMSE": "Dream Machine SE",
    "UDM": "Dream Machine",
    "UDMPRO": "Dream Machine Pro",
    "UDMPROMAX": "Dream Machine Pro Max",
    "UDR": "Dream Router",
    "UDWPRO": "Dream Wall Pro",
    "USG": "Security Gateway",
    "USG-PRO-4": "Security Gateway Pro",
    "US8": "Switch 8",
    "US8P60": "Switch 8 POE-60W",
    "US8P150": "Switch 8 POE-150W",
    "US24": "Switch 24",
    "US24P250": "Switch 24 POE-250W",
    "US48": "Switch 48",
    "US48P500": "Switch 48 POE-500W",
    "US48P750": "Switch 48 POE-750W",
    "USW-FLEX-MINI": "Flex Mini",
    "USW-FLEX": "Flex",
    "USW-24-POE": "Switch 24 POE",
    "USW-48-POE": "Switch 48 POE",
    "USW-PRO-24-POE": "Switch Pro 24 POE",
    "USW-PRO-48-POE": "Switch Pro 48 POE",
    "USW-PRO-MAX-24": "Switch Pro Max 24",
    "USW-PRO-MAX-48-POE": "Switch Pro Max 48 POE",
    "U2HSR": "UAP-AC-Lite",
    "U7PG2": "AP Pro",
    "U6M": "AP U6 Mesh",
    "U6IW": "AP U6 In-Wall",
    "U6PRO": "AP U6 Pro",
    "U6EXTD": "AP U6 Extender",
    "U6LITE": "AP U6 Lite",
    "UAP-AC-IW": "AP AC In-Wall",
    "UAP-AC-LITE": "AP AC Lite",
    "UAP-AC-LR": "AP AC LR",
    "UAP-AC-PRO": "AP AC Pro",
    "UAP-AC-HD": "AP AC HD",
    "UAP-FLEXHD": "AP Flex HD",
    "UAP-NANOHD": "AP NanoHD",
    "UAP-BEPRO": "AP BE Pro",
}


def _model_name(code: str) -> str:
    return _MODEL_NAMES.get(code, code or "Unknown")


def _classify_device(device: dict) -> str:
    """Return a normalised node type string."""
    dtype = device.get("type", "")
    if dtype in ("udm", "uxg"):
        return "gateway"
    if dtype == "ugw":
        return "gateway"
    if dtype == "usw":
        return "switch"
    if dtype == "uap":
        return "ap"
    # Fallback by model prefix
    model = (device.get("model") or "").upper()
    if model.startswith("UDM") or model.startswith("USG"):
        return "gateway"
    if model.startswith("USW") or model.startswith("US"):
        return "switch"
    if model.startswith("UAP") or model.startswith("U6") or model.startswith("U7"):
        return "ap"
    return "unknown"


def _uplink_mac(device: dict) -> str | None:
    """Return the MAC address of the device's uplink parent, or None."""
    uplink = device.get("uplink") or {}
    mac = uplink.get("uplink_mac") or device.get("uplink_mac")
    if mac:
        return mac.lower()
    return None


def _device_node(device: dict) -> dict:
    node_type = _classify_device(device)
    uplink = device.get("uplink") or {}
    sys = device.get("sys_stats") or {}

    # Radio info for APs
    radios: list[dict] = []
    for r in device.get("radio_table_stats") or []:
        radios.append(
            {
                "radio": r.get("name", ""),
                "channel": r.get("channel"),
                "tx_power": r.get("tx_power"),
                "num_sta": r.get("num_sta", 0),
                "tx_bytes_r": r.get("tx_bytes_r", 0),
                "rx_bytes_r": r.get("rx_bytes_r", 0),
            }
        )

    # Port summary for switches
    port_count = 0
    active_ports = 0
    for p in device.get("port_table") or []:
        if not p.get("is_uplink", False):
            port_count += 1
            if p.get("up"):
                active_ports += 1

    return {
        "id": device["mac"].lower(),
        "mac": device["mac"].lower(),
        "name": device.get("name") or _model_name(device.get("model", "")),
        "model": device.get("model", ""),
        "model_name": _model_name(device.get("model", "")),
        "type": node_type,
        "ip": device.get("ip", ""),
        "version": device.get("version", ""),
        "state": device.get("state", 0),
        "uptime": device.get("uptime", 0),
        "num_sta": device.get("num_sta", 0),
        "user_num_sta": device.get("user-num_sta", 0),
        "guest_num_sta": device.get("guest-num_sta", 0),
        "tx_bytes_r": uplink.get("tx_bytes_r") or device.get("uplink_tx_bytes_r") or 0,
        "rx_bytes_r": uplink.get("rx_bytes_r") or device.get("uplink_rx_bytes_r") or 0,
        "tx_bytes": device.get("tx_bytes", 0),
        "rx_bytes": device.get("rx_bytes", 0),
        "cpu": sys.get("cpu", 0),
        "mem": sys.get("mem", 0),
        "satisfaction": device.get("satisfaction"),
        "uplink_mac": _uplink_mac(device),
        # AP-specific
        "radios": radios,
        # Switch-specific
        "port_count": port_count,
        "active_ports": active_ports,
    }


def _client_node(client: dict) -> dict:
    is_wired = bool(client.get("is_wired"))
    return {
        "id": client["mac"].lower(),
        "mac": client["mac"].lower(),
        "name": (
            client.get("name")
            or client.get("hostname")
            or client.get("mac", "Unknown")
        ),
        "hostname": client.get("hostname", ""),
        "type": "wired_client" if is_wired else "wireless_client",
        "is_wired": is_wired,
        "ip": client.get("ip", ""),
        "oui": client.get("oui", ""),
        "network": client.get("network", ""),
        "uptime": client.get("uptime", 0),
        "tx_bytes_r": client.get("tx_bytes_r", 0),
        "rx_bytes_r": client.get("rx_bytes_r", 0),
        "tx_bytes": client.get("tx_bytes", 0),
        "rx_bytes": client.get("rx_bytes", 0),
        # Wireless
        "essid": client.get("essid", ""),
        "radio": client.get("radio", ""),
        "signal": client.get("signal"),
        "noise": client.get("noise"),
        "rssi": client.get("rssi"),
        "tx_rate": client.get("tx_rate", 0),
        "rx_rate": client.get("rx_rate", 0),
        "ap_mac": (client.get("ap_mac") or "").lower() or None,
        "sw_mac": (client.get("sw_mac") or "").lower() or None,
        "sw_port": client.get("sw_port"),
    }


def build_topology(raw: dict) -> dict:
    """
    Build the topology graph from raw UniFi API data.

    Returns:
        {
            "nodes": [...],
            "links": [...],
            "stats": {...},
        }
    """
    devices_raw: list[dict] = raw.get("devices", [])
    clients_raw: list[dict] = raw.get("clients", [])
    health_raw: list[dict] = raw.get("health", [])

    # ---- Infrastructure devices ----------------------------------------
    device_nodes: dict[str, dict] = {}
    for d in devices_raw:
        if not d.get("mac"):
            continue
        node = _device_node(d)
        device_nodes[node["id"]] = node

    # ---- Device-to-device uplink links ---------------------------------
    device_links: list[dict] = []
    for node in device_nodes.values():
        parent = node.get("uplink_mac")
        if parent and parent in device_nodes:
            device_links.append(
                {
                    "id": f"{parent}__{node['id']}",
                    "source": parent,
                    "target": node["id"],
                    "link_type": "uplink",
                    "tx_bytes_r": node["tx_bytes_r"],
                    "rx_bytes_r": node["rx_bytes_r"],
                }
            )

    # ---- Clients: group by parent device --------------------------------
    # parent_mac → list of client nodes
    groups: dict[str, list[dict]] = {}
    orphans: list[dict] = []

    for c in clients_raw:
        if not c.get("mac"):
            continue
        node = _client_node(c)
        parent = node.get("ap_mac") or node.get("sw_mac")
        if parent and parent in device_nodes:
            groups.setdefault(parent, []).append(node)
        else:
            orphans.append(node)

    # Build client-group aggregate nodes
    group_nodes: list[dict] = []
    group_links: list[dict] = []

    for parent_mac, clients in groups.items():
        gid = f"group_{parent_mac}"
        wired_count = sum(1 for c in clients if c["is_wired"])
        wireless_count = len(clients) - wired_count
        total_tx = sum(c["tx_bytes_r"] for c in clients)
        total_rx = sum(c["rx_bytes_r"] for c in clients)

        group_nodes.append(
            {
                "id": gid,
                "type": "client_group",
                "parent_mac": parent_mac,
                "name": f"{len(clients)} client{'s' if len(clients) != 1 else ''}",
                "num_sta": len(clients),
                "wired_count": wired_count,
                "wireless_count": wireless_count,
                "tx_bytes_r": total_tx,
                "rx_bytes_r": total_rx,
                "clients": clients,  # full client data for expansion
            }
        )

        group_links.append(
            {
                "id": f"{parent_mac}__{gid}",
                "source": parent_mac,
                "target": gid,
                "link_type": "client_group",
                "tx_bytes_r": total_tx,
                "rx_bytes_r": total_rx,
            }
        )

    # ---- Health summary -------------------------------------------------
    health_map: dict[str, Any] = {}
    for h in health_raw:
        sub = h.get("subsystem", "")
        health_map[sub] = h

    wan = health_map.get("wan") or {}
    lan = health_map.get("lan") or {}

    stats = {
        "num_devices": len(device_nodes),
        "num_clients": len(clients_raw),
        "num_groups": len(group_nodes),
        "wan_ip": wan.get("gw_addr", ""),
        "wan_tx_bytes_r": wan.get("tx_bytes_r", 0),
        "wan_rx_bytes_r": wan.get("rx_bytes_r", 0),
        "lan_ip": lan.get("ip", ""),
        "num_new_alarms": health_map.get("www", {}).get("num_new_alarms", 0),
        "last_updated": int(time.time()),
    }

    all_nodes = list(device_nodes.values()) + group_nodes
    all_links = device_links + group_links

    return {
        "nodes": all_nodes,
        "links": all_links,
        "clients": clients_raw,  # raw clients sent to frontend for expand
        "stats": stats,
    }
