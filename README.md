# ✈ Packet Skies

Ever wonder what's actually flying across your network right now? Packet Skies
turns your live network traffic into a real-time air traffic scene — every
packet that hits your interface becomes a plane in the sky. HTTPS traffic rolls
in as wide-body airliners, DNS queries buzz past as prop planes, ICMP packets
dart around as helicopters, and SMB broadcasts drift by like blimps.

The sky is split into randomly assigned, dedicated flight lanes — outbound
traffic flies one way, inbound the other — managed by an ATC clearance system
that ensures planes never collide. The sky even cycles through a full day/night
cycle (starting from your real local time), complete with a moving sun, moon,
stars, and clouds.

Click any plane to inspect the packet underneath it.

---

## What it does

- **Live packet capture** — sniffs your actual network interface using scapy and
  streams every packet to your browser over a WebSocket in real time.
- **7 aircraft types** — each rendered as a detailed side-profile with shading,
  navigation lights, and contrails. The protocol determines the type, the packet
  size determines how big it is.
- **ATC lane system** — the sky is divided into dedicated flight lanes with
  random directions, assigned at startup. Each packet is cleared into a free
  lane or held if none is available. Planes never overlap.
- **Click to inspect** — click any plane to open a flight record showing the
  source, destination, port, transport, size, TCP flags, TTL, and capture time.
  Copy the remote address to your clipboard with one click.
- **Day/night sky** — the sun and moon arc across the sky in real time. Stars
  twinkle at night, clouds darken, and nav lights glow brighter.
- **Built-in simulator** — if you can't run live capture, a realistic traffic
  generator kicks in automatically so the app always works.

### Plane types at a glance

| Protocol              | Aircraft     | Direction |
| --------------------- | ------------ | --------- |
| HTTPS / TLS           | Airliner     | →         |
| HTTP / QUIC / SSH / DB | Jet         | →         |
| DNS / DHCP / Email    | Prop plane   | →         |
| ARP                   | Biplane      | varies    |
| ICMP                  | Helicopter   | varies    |
| NTP / SSDP / MQTT     | Glider       | varies    |
| SMB / NetBIOS         | Blimp        | varies    |

Outbound packets fly left→right, inbound fly right→left. Larger packets = larger planes.

---

## Installation

You'll need **Python 3.9+** and, for live capture on Windows, **Npcap**.

### 1. Install Npcap (Windows only — for real packet capture)

Download and install the free version from **https://npcap.com**.  
During install, check **"Install Npcap in WinPcap API-compatible mode"** to
make sure scapy can find it.

> You can skip this entirely and still use the built-in simulator — but you
> won't see real packets without it.

### 2. Install Python dependencies

It's recommended to use a virtual environment to keep things tidy:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Or install globally if you prefer:

```powershell
pip install -r requirements.txt
```

The only dependencies are `aiohttp` (the web server) and `scapy` (packet capture).

---

## Running it

```powershell
python backend/server.py
```

Then open your browser to **http://127.0.0.1:8000**.

The badge in the top-left of the app tells you whether you're seeing
**LIVE CAPTURE** (real packets from your network) or **SIMULATOR** (synthetic traffic).

### Live capture on Windows

Packet capture works without elevation if Npcap is installed in non-admin mode
(the default). If you see capture errors, try running your terminal as
Administrator.

Specify which interface to capture on — especially useful if you have multiple
network adapters (Wi-Fi, Ethernet, VPN, etc.):

```powershell
# list available interfaces
python -c "from scapy.all import get_working_ifaces; [print(i.name) for i in get_working_ifaces()]"

# capture on a specific interface
python backend/server.py --iface "Wi-Fi"

# narrow it down with a BPF filter
python backend/server.py --iface "Wi-Fi" --filter "tcp port 443"
```

### Force the simulator (no Npcap needed)

```powershell
python backend/server.py --simulate
```

This generates realistic synthetic traffic so you can explore the UI without
any capture setup.

---

## All options

| Flag           | Default       | Description                                         |
| -------------- | ------------- | --------------------------------------------------- |
| `--port`       | `8000`        | Port to serve the app on                            |
| `--host`       | `127.0.0.1`   | Address to bind to (`0.0.0.0` to expose on the LAN) |
| `--iface`      | *(auto)*      | Network interface to capture on (e.g. `"Wi-Fi"`)    |
| `--filter`     | *(none)*      | BPF filter string (e.g. `"tcp port 443"`)           |
| `--simulate`   | *(off)*       | Force the synthetic traffic simulator               |

---

## Controls

| Control        | What it does                                                  |
| -------------- | ------------------------------------------------------------- |
| **⏸ Pause**   | Freeze plane spawning (packets still count, just not shown)   |
| **⤡ Lanes**   | Toggle the flight lane guides on/off                          |
| **✦ Clear**   | Remove all planes from the sky                                |
| **Speed**      | Slider to speed up or slow down plane movement                |
| *Legend*       | Click a protocol row to filter that type in or out            |
| *Click a plane* | Open its full packet details; copy the remote address        |
