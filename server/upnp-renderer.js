import { Server as SSDPServer } from 'node-ssdp';
import { EventEmitter } from 'events';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

function getRendererId() {
  const directory = new URL('../.local/', import.meta.url);
  const file = new URL('renderer-id', directory);
  mkdirSync(directory, { recursive: true });
  try {
    writeFileSync(file, randomUUID(), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFileSync(file, 'utf8').trim();
}

/**
 * Servidor DLNA / UPnP MediaRenderer (DMR)
 * Permite que cualquier app de transmisión en la tablet (Web Video Caster, Tubio, BubbleUPnP, SmartView, etc.)
 * detecte este equipo como una TV / Pantalla inteligente y transmita video directamente.
 */
export class UpnpMediaRenderer extends EventEmitter {
  constructor({ port = 3000, localIp = '127.0.0.1', friendlyName = 'CastScreen Receptor (PC/TV)' } = {}) {
    super();
    this.port = port;
    this.localIp = localIp;
    this.friendlyName = friendlyName;
    this.uuid = getRendererId();
    this.ssdpServer = null;

    // Estado de reproducción actual para responder consultas de la tablet
    this.state = {
      transportState: 'STOPPED', // STOPPED, PLAYING, PAUSED_PLAYBACK
      currentUri: '',
      currentTitle: 'Esperando transmisión...',
      currentMetadata: '',
      duration: 0, // segundos
      position: 0, // segundos
      volume: 100,
      muted: false
    };
  }

  updateConfig(localIp, port) {
    this.localIp = localIp;
    this.port = port;
  }

  getDeviceDescriptionXml() {
    const location = `http://${this.localIp}:${this.port}`;
    return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion>
    <major>1</major>
    <minor>0</minor>
  </specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>${this.escapeXml(this.friendlyName)}</friendlyName>
    <manufacturer>CastScreen Pro Engine</manufacturer>
    <manufacturerURL>https://github.com/castscreen</manufacturerURL>
    <modelDescription>Receptor de Video Wi-Fi DLNA y Web</modelDescription>
    <modelName>CastScreen Pro</modelName>
    <modelNumber>1.0</modelNumber>
    <UDN>uuid:${this.uuid}</UDN>
    <iconList>
      <icon>
        <mimetype>image/png</mimetype>
        <width>128</width>
        <height>128</height>
        <depth>24</depth>
        <url>/icons/icon-128.png</url>
      </icon>
    </iconList>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:AVTransport</serviceId>
        <SCPDURL>/upnp/avtransport.xml</SCPDURL>
        <controlURL>/upnp/control/AVTransport</controlURL>
        <eventSubURL>/upnp/events/AVTransport</eventSubURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId>
        <SCPDURL>/upnp/renderingcontrol.xml</SCPDURL>
        <controlURL>/upnp/control/RenderingControl</controlURL>
        <eventSubURL>/upnp/events/RenderingControl</eventSubURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
        <SCPDURL>/upnp/connectionmanager.xml</SCPDURL>
        <controlURL>/upnp/control/ConnectionManager</controlURL>
        <eventSubURL>/upnp/events/ConnectionManager</eventSubURL>
      </service>
    </serviceList>
    <presentationURL>${location}/</presentationURL>
  </device>
</root>`;
  }

  getAvTransportScpdXml() {
    return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>SetAVTransportURI</name></action>
    <action><name>Play</name></action>
    <action><name>Pause</name></action>
    <action><name>Stop</name></action>
    <action><name>Seek</name></action>
    <action><name>GetTransportInfo</name></action>
    <action><name>GetPositionInfo</name></action>
    <action><name>GetMediaInfo</name></action>
    <action><name>GetDeviceCapabilities</name></action>
    <action><name>GetTransportSettings</name></action>
  </actionList>
</scpd>`;
  }

  getRenderingControlScpdXml() {
    return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>SetVolume</name></action>
    <action><name>GetVolume</name></action>
    <action><name>SetMute</name></action>
    <action><name>GetMute</name></action>
  </actionList>
</scpd>`;
  }

  getConnectionManagerScpdXml() {
    return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>GetProtocolInfo</name></action>
    <action><name>GetCurrentConnectionIDs</name></action>
    <action><name>GetCurrentConnectionInfo</name></action>
  </actionList>
</scpd>`;
  }

  handleSoapRequest(service, action, bodyStr) {
    const actionClean = action.replace(/.*#/, '').replace(/"/g, '').trim();

    if (service === 'AVTransport') {
      return this.handleAvTransportAction(actionClean, bodyStr);
    }
    if (service === 'RenderingControl') {
      return this.handleRenderingControlAction(actionClean, bodyStr);
    }
    if (service === 'ConnectionManager') {
      return this.handleConnectionManagerAction(actionClean, bodyStr);
    }

    return this.createSoapResponse('Error', '<Error>Servicio no soportado</Error>');
  }

  handleAvTransportAction(action, bodyStr) {
    switch (action) {
      case 'SetAVTransportURI': {
        const uriMatch = bodyStr.match(/<CurrentURI>(.*?)<\/CurrentURI>/s);
        const metaMatch = bodyStr.match(/<CurrentURIMetaData>(.*?)<\/CurrentURIMetaData>/s);

        const currentUri = uriMatch ? this.unescapeXml(uriMatch[1].trim()) : '';
        const currentMetadata = metaMatch ? this.unescapeXml(metaMatch[1].trim()) : '';

        let title = 'Video recibido de Tablet';
        const titleMatch = currentMetadata.match(/<dc:title>(.*?)<\/dc:title>/i);
        if (titleMatch && titleMatch[1]) {
          title = this.unescapeXml(titleMatch[1].trim());
        }

        this.state.currentUri = currentUri;
        this.state.currentTitle = title;
        this.state.currentMetadata = currentMetadata;
        this.state.transportState = 'STOPPED';

        this.emit('command', {
          action: 'set_uri',
          uri: currentUri,
          title,
          metadata: currentMetadata
        });

        return this.createSoapResponse('SetAVTransportURIResponse', '', 'AVTransport');
      }

      case 'Play': {
        this.state.transportState = 'PLAYING';
        this.emit('command', { action: 'play' });
        return this.createSoapResponse('PlayResponse', '', 'AVTransport');
      }

      case 'Pause': {
        this.state.transportState = 'PAUSED_PLAYBACK';
        this.emit('command', { action: 'pause' });
        return this.createSoapResponse('PauseResponse', '', 'AVTransport');
      }

      case 'Stop': {
        this.state.transportState = 'STOPPED';
        this.emit('command', { action: 'stop' });
        return this.createSoapResponse('StopResponse', '', 'AVTransport');
      }

      case 'Seek': {
        const targetMatch = bodyStr.match(/<Target>(.*?)<\/Target>/);
        const target = targetMatch ? targetMatch[1].trim() : '00:00:00';
        const seconds = this.parseTimeStringToSeconds(target);

        this.state.position = seconds;
        this.emit('command', { action: 'seek', timeStr: target, seconds });
        return this.createSoapResponse('SeekResponse', '', 'AVTransport');
      }

      case 'GetTransportInfo': {
        const xml = `
          <CurrentTransportState>${this.state.transportState}</CurrentTransportState>
          <CurrentTransportStatus>OK</CurrentTransportStatus>
          <CurrentSpeed>1</CurrentSpeed>`;
        return this.createSoapResponse('GetTransportInfoResponse', xml, 'AVTransport');
      }

      case 'GetPositionInfo': {
        const durationStr = this.secondsToTimeString(this.state.duration);
        const positionStr = this.secondsToTimeString(this.state.position);
        const xml = `
          <Track>1</Track>
          <TrackDuration>${durationStr}</TrackDuration>
          <TrackMetaData>${this.escapeXml(this.state.currentMetadata)}</TrackMetaData>
          <TrackURI>${this.escapeXml(this.state.currentUri)}</TrackURI>
          <RelTime>${positionStr}</RelTime>
          <AbsTime>${positionStr}</AbsTime>
          <RelCount>2147483647</RelCount>
          <AbsCount>2147483647</AbsCount>`;
        return this.createSoapResponse('GetPositionInfoResponse', xml, 'AVTransport');
      }

      case 'GetMediaInfo': {
        const durationStr = this.secondsToTimeString(this.state.duration);
        const xml = `
          <NrTracks>1</NrTracks>
          <MediaDuration>${durationStr}</MediaDuration>
          <CurrentURI>${this.escapeXml(this.state.currentUri)}</CurrentURI>
          <CurrentURIMetaData>${this.escapeXml(this.state.currentMetadata)}</CurrentURIMetaData>
          <NextURI></NextURI>
          <NextURIMetaData></NextURIMetaData>
          <PlayMedium>NETWORK</PlayMedium>
          <RecordMedium>NOT_IMPLEMENTED</RecordMedium>
          <WriteStatus>NOT_IMPLEMENTED</WriteStatus>`;
        return this.createSoapResponse('GetMediaInfoResponse', xml, 'AVTransport');
      }

      case 'GetDeviceCapabilities': {
        const xml = `
          <PlayMedia>NETWORK</PlayMedia>
          <RecMedia>NOT_IMPLEMENTED</RecMedia>
          <RecQualityModes>NOT_IMPLEMENTED</RecQualityModes>`;
        return this.createSoapResponse('GetDeviceCapabilitiesResponse', xml, 'AVTransport');
      }

      case 'GetTransportSettings': {
        const xml = `
          <PlayMode>NORMAL</PlayMode>
          <RecQualityMode>NOT_IMPLEMENTED</RecQualityMode>`;
        return this.createSoapResponse('GetTransportSettingsResponse', xml, 'AVTransport');
      }

      default:
        return this.createSoapResponse(`${action}Response`, '', 'AVTransport');
    }
  }

  handleRenderingControlAction(action, bodyStr) {
    switch (action) {
      case 'SetVolume': {
        const volMatch = bodyStr.match(/<DesiredVolume>(.*?)<\/DesiredVolume>/);
        const volume = volMatch ? parseInt(volMatch[1], 10) : 100;
        this.state.volume = volume;
        this.emit('command', { action: 'set_volume', volume });
        return this.createSoapResponse('SetVolumeResponse', '', 'RenderingControl');
      }

      case 'GetVolume': {
        const xml = `<CurrentVolume>${this.state.volume}</CurrentVolume>`;
        return this.createSoapResponse('GetVolumeResponse', xml, 'RenderingControl');
      }

      case 'SetMute': {
        const muteMatch = bodyStr.match(/<DesiredMute>(.*?)<\/DesiredMute>/);
        const muted = muteMatch ? muteMatch[1] === '1' || muteMatch[1] === 'true' : false;
        this.state.muted = muted;
        this.emit('command', { action: 'set_mute', muted });
        return this.createSoapResponse('SetMuteResponse', '', 'RenderingControl');
      }

      case 'GetMute': {
        const xml = `<CurrentMute>${this.state.muted ? '1' : '0'}</CurrentMute>`;
        return this.createSoapResponse('GetMuteResponse', xml, 'RenderingControl');
      }

      default:
        return this.createSoapResponse(`${action}Response`, '', 'RenderingControl');
    }
  }

  handleConnectionManagerAction(action) {
    switch (action) {
      case 'GetProtocolInfo': {
        const xml = `<Source></Source><Sink>http-get:*:video/mp4:*,http-get:*:video/*:*,http-get:*:audio/*:*,http-get:*:application/vnd.apple.mpegurl:*</Sink>`;
        return this.createSoapResponse('GetProtocolInfoResponse', xml, 'ConnectionManager');
      }
      case 'GetCurrentConnectionIDs': {
        const xml = `<ConnectionIDs>0</ConnectionIDs>`;
        return this.createSoapResponse('GetCurrentConnectionIDsResponse', xml, 'ConnectionManager');
      }
      case 'GetCurrentConnectionInfo': {
        const xml = `
          <RcsID>0</RcsID>
          <AVTransportID>0</AVTransportID>
          <ProtocolInfo>http-get:*:video/mp4:*</ProtocolInfo>
          <PeerConnectionManager></PeerConnectionManager>
          <PeerConnectionID>-1</PeerConnectionID>
          <Direction>Input</Direction>
          <Status>OK</Status>`;
        return this.createSoapResponse('GetCurrentConnectionInfoResponse', xml, 'ConnectionManager');
      }
      default:
        return this.createSoapResponse(`${action}Response`, '', 'ConnectionManager');
    }
  }

  createSoapResponse(actionName, innerXml, serviceType = 'AVTransport') {
    return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${actionName} xmlns:u="urn:schemas-upnp-org:service:${serviceType}:1">
      ${innerXml}
    </u:${actionName}>
  </s:Body>
</s:Envelope>`;
  }

  async startSsdp() {
    if (this.ssdpServer) {
      await this.ssdpServer.stop();
    }

    const location = `http://${this.localIp}:${this.port}/upnp/description.xml`;

    this.ssdpServer = new SSDPServer({
      location,
      udn: `uuid:${this.uuid}`,
      suppressRootDeviceAdvertisements: false,
      adInterval: 3000,
      interval: 3000
    });

    // Anunciar tipos de dispositivos UPnP / DLNA
    this.ssdpServer.addUSN('upnp:rootdevice');
    this.ssdpServer.addUSN(`uuid:${this.uuid}::upnp:rootdevice`);
    this.ssdpServer.addUSN(`uuid:${this.uuid}`);
    this.ssdpServer.addUSN('urn:schemas-upnp-org:device:MediaRenderer:1');
    this.ssdpServer.addUSN(`uuid:${this.uuid}::urn:schemas-upnp-org:device:MediaRenderer:1`);
    this.ssdpServer.addUSN('urn:schemas-upnp-org:service:AVTransport:1');
    this.ssdpServer.addUSN('urn:schemas-upnp-org:service:RenderingControl:1');
    this.ssdpServer.addUSN('urn:schemas-upnp-org:service:ConnectionManager:1');
    // Anunciar DIAL (usado por YouTube, SmartView y Web Video Caster)
    this.ssdpServer.addUSN('urn:dial-multiscreen-org:service:dial:1');
    this.ssdpServer.addUSN('urn:dial-multiscreen-org:device:dial:1');

    await this.ssdpServer.start();
  }

  stopSsdp() {
    if (this.ssdpServer) {
      try {
        this.ssdpServer.stop();
      } catch (e) {
        // Ignorar
      }
    }
  }

  updatePlaybackState({ state, duration, position, volume, muted }) {
    if (state) this.state.transportState = state;
    if (duration !== undefined) this.state.duration = duration;
    if (position !== undefined) this.state.position = position;
    if (volume !== undefined) this.state.volume = volume;
    if (muted !== undefined) this.state.muted = muted;
  }

  secondsToTimeString(sec) {
    if (!sec || isNaN(sec)) return '00:00:00';
    const s = Math.floor(sec);
    const hours = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    const seconds = s % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }

  parseTimeStringToSeconds(timeStr) {
    if (!timeStr) return 0;
    const parts = timeStr.split(':').map((p) => parseFloat(p) || 0);
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return parseFloat(timeStr) || 0;
  }

  escapeXml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  unescapeXml(str) {
    if (!str) return '';
    return str
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');
  }
}
