export interface MeetingRoomView {
  id: string;
  orgId: string;
  unitId: string | null;
  unitName: string | null;
  slug: string;
  title: string;
  description: string;
  roomName: string;
  guestLobby: boolean;
  active: boolean;
  joinUrl: string;
  publicUrl: string;
  videoEnabled: boolean;
  canManage?: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
