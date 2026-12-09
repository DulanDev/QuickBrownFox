import { RpcPeer, type RpcHandlers, type RpcPeerOptions } from "@quickbrownfox/protocol";
import type { WebSocket } from "ws";

/** Wrap a WebSocket in an RpcPeer that fails its pending calls when the socket closes. */
export function peerOver(
  ws: WebSocket,
  handlers: RpcHandlers,
  options: RpcPeerOptions & { closedMessage: string },
): RpcPeer {
  const peer = new RpcPeer((message) => ws.send(JSON.stringify(message)), handlers, options);
  ws.on("message", (data) => {
    let message: unknown;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    peer.receive(message);
  });
  ws.on("close", () => peer.close("NOT_CONNECTED", options.closedMessage));
  return peer;
}
