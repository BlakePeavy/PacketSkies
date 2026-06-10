"""
Network Packet -> Plane visualizer backend.

Captures live network packets with scapy (requires admin/root + Npcap on
Windows) and streams a compact JSON description of each packet to connected
browsers over a WebSocket. Also serves the static frontend.

If scapy is unavailable or packet capture is not permitted, a built-in
traffic *simulator* generates realistic-looking packets so the visualizer
still works out of the box.

Run:
    python backend/server.py                # auto: real capture, fallback to sim
    python backend/server.py --simulate     # force the simulator
    python backend/server.py --iface "Wi-Fi"  # pick a capture interface
    python backend/server.py --port 8080
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import socket
import threading
import time
from pathlib import Path

from aiohttp import web, WSMsgType

# --- Optional scapy import (real capture) -----------------------------------
try:
    from scapy.all import sniff, IP, IPv6, TCP, UDP, ICMP, ARP, DNS  # type: ignore
    SCAPY_AVAILABLE = True
except Exception:  # pragma: no cover - depends on environment
    SCAPY_AVAILABLE = False


FRONTEND_DIR = (Path(__file__).resolve().parent.parent / "frontend").resolve()


# Well-known ports -> friendly application protocol name.
WELL_KNOWN_PORTS = {
    20: "FTP", 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP",
    53: "DNS", 67: "DHCP", 68: "DHCP", 69: "TFTP", 80: "HTTP",
    110: "POP3", 119: "NNTP", 123: "NTP", 143: "IMAP", 161: "SNMP",
    179: "BGP", 194: "IRC", 389: "LDAP", 443: "HTTPS", 465: "SMTPS",
    587: "SMTP", 636: "LDAPS", 993: "IMAPS", 995: "POP3S",
    1433: "MSSQL", 1521: "Oracle", 1883: "MQTT", 3306: "MySQL",
    3389: "RDP", 5060: "SIP", 5222: "XMPP", 5353: "mDNS",
    5432: "PostgreSQL", 5900: "VNC", 6379: "Redis", 8080: "HTTP-Alt",
    8443: "HTTPS-Alt", 9200: "Elasticsearch", 11211: "Memcached",
    27017: "MongoDB", 137: "NetBIOS", 138: "NetBIOS", 139: "NetBIOS",
    445: "SMB", 500: "IKE", 1900: "SSDP", 3478: "STUN",
}


def get_local_ips() -> set[str]:
    """Best-effort list of this machine's own IP addresses."""
    ips: set[str] = {"127.0.0.1", "::1"}
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None):
            ips.add(info[4][0])
    except Exception:
        pass
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    return ips


LOCAL_IPS = get_local_ips()


def classify(transport: str, sport: int | None, dport: int | None) -> str:
    """Pick a friendly application-protocol label for coloring/plane type."""
    for p in (dport, sport):
        if p in WELL_KNOWN_PORTS:
            return WELL_KNOWN_PORTS[p]
    # QUIC commonly rides on UDP/443
    if transport == "UDP" and (sport == 443 or dport == 443):
        return "QUIC"
    return transport


def packet_to_dict(pkt) -> dict | None:
    """Convert a scapy packet into the compact dict we stream to the browser."""
    try:
        length = len(pkt)
        src = dst = None
        sport = dport = None
        transport = "OTHER"
        ttl = None
        flags = None

        if pkt.haslayer(IP):
            src = pkt[IP].src
            dst = pkt[IP].dst
            ttl = int(pkt[IP].ttl)
        elif pkt.haslayer(IPv6):
            src = pkt[IPv6].src
            dst = pkt[IPv6].dst
            ttl = int(getattr(pkt[IPv6], "hlim", 0))
        elif pkt.haslayer(ARP):
            transport = "ARP"
            src = pkt[ARP].psrc
            dst = pkt[ARP].pdst

        if pkt.haslayer(TCP):
            transport = "TCP"
            sport = int(pkt[TCP].sport)
            dport = int(pkt[TCP].dport)
            flags = str(pkt[TCP].flags)
        elif pkt.haslayer(UDP):
            transport = "UDP"
            sport = int(pkt[UDP].sport)
            dport = int(pkt[UDP].dport)
        elif pkt.haslayer(ICMP):
            transport = "ICMP"

        app = classify(transport, sport, dport)
        if pkt.haslayer(DNS):
            app = "DNS"

        direction = "in"
        if src in LOCAL_IPS:
            direction = "out"
        elif dst in LOCAL_IPS:
            direction = "in"

        return {
            "t": time.time(),
            "src": src or "?",
            "dst": dst or "?",
            "sport": sport,
            "dport": dport,
            "transport": transport,
            "app": app,
            "len": length,
            "ttl": ttl,
            "flags": flags,
            "dir": direction,
        }
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Simulator: realistic-ish synthetic traffic when capture isn't available.
# ---------------------------------------------------------------------------
class Simulator:
    REMOTE_HOSTS = [
        "142.250.72.110", "151.101.1.140", "13.107.42.14", "104.16.85.20",
        "20.190.159.0", "185.199.108.153", "8.8.8.8", "1.1.1.1",
        "157.240.22.35", "52.96.7.242", "23.45.12.88", "199.232.45.1",
    ]
    APPS = [
        ("HTTPS", "TCP", 443, 0.40),
        ("QUIC", "UDP", 443, 0.12),
        ("DNS", "UDP", 53, 0.14),
        ("HTTP", "TCP", 80, 0.06),
        ("TLS", "TCP", 443, 0.05),
        ("SSH", "TCP", 22, 0.03),
        ("NTP", "UDP", 123, 0.03),
        ("mDNS", "UDP", 5353, 0.04),
        ("ICMP", "ICMP", None, 0.04),
        ("ARP", "ARP", None, 0.04),
        ("SMB", "TCP", 445, 0.02),
        ("RDP", "TCP", 3389, 0.01),
        ("MQTT", "TCP", 1883, 0.02),
    ]

    def __init__(self) -> None:
        self.local = "192.168.1." + str(random.randint(2, 240))

    def make(self) -> dict:
        r = random.random()
        cum = 0.0
        app, transport, port, _ = self.APPS[0]
        for a, t, p, w in self.APPS:
            cum += w
            if r <= cum:
                app, transport, port = a, t, p
                break

        outbound = random.random() < 0.5
        remote = random.choice(self.REMOTE_HOSTS)
        if outbound:
            src, dst = self.local, remote
            sport = random.randint(49152, 65535)
            dport = port
        else:
            src, dst = remote, self.local
            sport = port
            dport = random.randint(49152, 65535)

        if transport in ("ARP", "ICMP"):
            sport = dport = None

        # Sizes loosely modeled per protocol.
        if app in ("HTTPS", "HTTP", "TLS", "SMB", "RDP"):
            length = int(random.gauss(900, 600))
        elif app in ("DNS", "mDNS", "NTP", "ARP"):
            length = int(random.gauss(90, 30))
        elif app == "QUIC":
            length = int(random.gauss(700, 400))
        else:
            length = int(random.gauss(300, 200))
        length = max(42, min(length, 1514))

        return {
            "t": time.time(),
            "src": src or "?",
            "dst": dst or "?",
            "sport": sport,
            "dport": dport,
            "transport": transport,
            "app": app,
            "len": length,
            "ttl": random.choice([64, 128, 255, 56]),
            "flags": random.choice(["S", "SA", "A", "PA", "FA", None]) if transport == "TCP" else None,
            "dir": "out" if outbound else "in",
        }


# ---------------------------------------------------------------------------
# Server
# ---------------------------------------------------------------------------
class PacketServer:
    def __init__(self, simulate: bool, iface: str | None, bpf: str | None) -> None:
        self.simulate = simulate
        self.iface = iface
        self.bpf = bpf
        self.clients: set[web.WebSocketResponse] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self._stop = threading.Event()
        self.mode = "simulator"

    # -- broadcasting --------------------------------------------------------
    def emit(self, packet: dict) -> None:
        """Thread-safe hand-off from capture thread to the asyncio loop."""
        if self.loop is None:
            return
        self.loop.call_soon_threadsafe(self._broadcast, packet)

    def _broadcast(self, packet: dict) -> None:
        if not self.clients:
            return
        data = json.dumps(packet)
        for ws in list(self.clients):
            if not ws.closed:
                asyncio.create_task(self._safe_send(ws, data))

    async def _safe_send(self, ws: web.WebSocketResponse, data: str) -> None:
        try:
            await ws.send_str(data)
        except Exception:
            self.clients.discard(ws)

    # -- capture / simulation ------------------------------------------------
    def start_capture(self) -> None:
        use_real = SCAPY_AVAILABLE and not self.simulate
        if use_real:
            self.mode = "capture"
            t = threading.Thread(target=self._capture_loop, daemon=True)
        else:
            self.mode = "simulator"
            t = threading.Thread(target=self._simulate_loop, daemon=True)
        t.start()

    def _capture_loop(self) -> None:
        def cb(pkt):
            d = packet_to_dict(pkt)
            if d:
                self.emit(d)
        try:
            sniff(
                prn=cb,
                store=False,
                iface=self.iface,
                filter=self.bpf,
                stop_filter=lambda _p: self._stop.is_set(),
            )
        except Exception as exc:  # permission / Npcap missing -> fall back
            print(f"[!] Live capture failed ({exc}); switching to simulator.")
            self.mode = "simulator"
            self._simulate_loop()

    def _simulate_loop(self) -> None:
        sim = Simulator()
        while not self._stop.is_set():
            # Bursty arrival pattern.
            burst = random.randint(1, 4)
            for _ in range(burst):
                self.emit(sim.make())
            time.sleep(random.uniform(0.05, 0.45))

    def stop(self) -> None:
        self._stop.set()


# -- aiohttp handlers --------------------------------------------------------
async def index_handler(request: web.Request) -> web.Response:
    return web.FileResponse(FRONTEND_DIR / "index.html")


async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    server: PacketServer = request.app["server"]
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    server.clients.add(ws)
    # Tell the client which mode we're in.
    await ws.send_str(json.dumps({"_meta": True, "mode": server.mode}))
    try:
        async for msg in ws:
            if msg.type == WSMsgType.ERROR:
                break
    finally:
        server.clients.discard(ws)
    return ws


async def on_startup(app: web.Application) -> None:
    server: PacketServer = app["server"]
    server.loop = asyncio.get_running_loop()
    server.start_capture()
    print(f"[*] Capture mode: {server.mode}")


async def on_cleanup(app: web.Application) -> None:
    app["server"].stop()


def build_app(server: PacketServer) -> web.Application:
    app = web.Application()
    app["server"] = server
    app.router.add_get("/", index_handler)
    app.router.add_get("/ws", ws_handler)
    app.router.add_static("/static", FRONTEND_DIR, show_index=False)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="Network packets as planes in the sky.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--simulate", action="store_true", help="Force the traffic simulator.")
    parser.add_argument("--iface", default=None, help="Capture interface (e.g. \"Wi-Fi\").")
    parser.add_argument("--filter", dest="bpf", default=None, help="BPF capture filter.")
    args = parser.parse_args()

    server = PacketServer(simulate=args.simulate, iface=args.iface, bpf=args.bpf)
    app = build_app(server)

    print("=" * 58)
    print("  Network Packets -> Planes in the Sky")
    print(f"  Open:  http://{args.host}:{args.port}")
    if not SCAPY_AVAILABLE:
        print("  scapy not installed -> running SIMULATOR mode.")
    elif args.simulate:
        print("  --simulate flag set -> SIMULATOR mode.")
    else:
        print("  Live capture needs admin/root + Npcap (Windows).")
    print("=" * 58)

    web.run_app(app, host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
