import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..", "..");
const BASE_TEMPLATE_PRPROJ = path.join(ENGINE_ROOT, "assets", "premiere", "base_template.prproj");

function clampDimension(val: number | undefined, fallback: number): number {
  const n = Math.round(Number(val) || fallback);
  if (n < 240 || n > 8192) return fallback;
  return n % 2 === 0 ? n : n + 1;
}

function escapeXmlText(val: string): string {
  return val.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Generates a fresh Premiere Pro (.prproj) seed project containing a native
 * Adjustment Layer matching the active sequence dimensions so the UXP plugin
 * can silently import it via `project.importSequences` with zero manual setup.
 */
export async function createAdjustmentLayerTemplateProject(
  widthInput?: number,
  heightInput?: number,
  layerNameInput?: string
): Promise<{ prprojPath: string; sequenceGuid: string }> {
  const width = clampDimension(widthInput, 1920);
  const height = clampDimension(heightInput, 1080);
  const rawLayerName = (layerNameInput || "").trim() || "Camada de Ajuste";
  const safeXmlName = escapeXmlText(rawLayerName);

  const gz = await fs.readFile(BASE_TEMPLATE_PRPROJ);
  let xml = zlib.gunzipSync(gz).toString("utf8");

  const seedSeqGuid = randomUUID();
  const mcUid = randomUUID();
  const mediaUid = randomUUID();
  const clipItemUid = randomUUID();
  const subClipUuid = randomUUID();
  const mcClipUuid = randomUUID();

  // Replace base 1080p sequence GUID with a fresh GUID for clean isolated import
  xml = xml.replaceAll("fe485d67-6218-4092-a041-bab56bcb68d0", seedSeqGuid);

  // Update sequence preview frame dimensions and recognizable temporary name
  xml = xml.replace(
    new RegExp(`(<Sequence ObjectUID="${seedSeqGuid}"[\\s\\S]*?<MZ\\.Sequence\\.PreviewFrameSizeHeight>)\\d+(</MZ\\.Sequence\\.PreviewFrameSizeHeight>)`),
    `$1${height}$2`
  );
  xml = xml.replace(
    new RegExp(`(<Sequence ObjectUID="${seedSeqGuid}"[\\s\\S]*?<MZ\\.Sequence\\.PreviewFrameSizeWidth>)\\d+(</MZ\\.Sequence\\.PreviewFrameSizeWidth>)`),
    `$1${width}$2`
  );
  xml = xml.replace(
    new RegExp(`(<Sequence ObjectUID="${seedSeqGuid}"[\\s\\S]*?<Name>)1080p 23\\.98(</Name>)`),
    "$1__DropCut_Adj_Seed__$2"
  );

  // Match VideoTrackGroup ObjectID="64" frame rect to sequence
  xml = xml.replace(
    /(<VideoTrackGroup ObjectID="64"[\s\S]*?<FrameRect>)0,0,1920,1080(<\/FrameRect>)/,
    `$10,0,${width},${height}$2`
  );

  // Place our Adjustment Layer track item (ObjectID 200) onto V1 of the seed sequence
  xml = xml.replace(
    /(<VideoClipTrack ObjectUID="71eb52ba-e250-443a-a19a-d646c6286040"[\s\S]*?<ClipItems Version="3">\r?\n)/,
    `$1\t\t\t\t<TrackItems Version="1">\n\t\t\t\t\t<TrackItem Index="0" ObjectRef="200"/>\n\t\t\t\t</TrackItems>\n`
  );

  // Register ClipProjectItem inside RootProjectItem
  xml = xml.replace(
    /(<RootProjectItem[\s\S]*?<Items Version="1">[\s\S]*?)(\r?\n\t\t\t<\/Items>\r?\n\t\t<\/ProjectItemContainer>\r?\n\t<\/RootProjectItem>)/,
    `$1\n\t\t\t\t<Item Index="7" ObjectURef="${clipItemUid}"/>$2`
  );

  xml = xml.replace("<NextID>1000001</NextID>", "<NextID>1000010</NextID>");

  const adjObjectsXml = `
\t<VideoClipTrackItem ObjectID="200" ClassID="368b0406-29e3-4923-9fcd-094fbf9a1089" Version="6">
\t\t<ClipTrackItem Version="8">
\t\t\t<ComponentOwner Version="1">
\t\t\t\t<Components ObjectRef="201"/>
\t\t\t</ComponentOwner>
\t\t\t<TrackItem Version="3">
\t\t\t\t<Start>0</Start>
\t\t\t\t<End>1270080000000</End>
\t\t\t</TrackItem>
\t\t\t<SubClip ObjectRef="202"/>
\t\t</ClipTrackItem>
\t\t<PixelAspectRatio>1,1</PixelAspectRatio>
\t\t<FrameRect>0,0,${width},${height}</FrameRect>
\t</VideoClipTrackItem>
\t<VideoComponentChain ObjectID="201" ClassID="0970e08a-f58f-4108-b29a-1a717b8e12e2" Version="3">
\t\t<DefaultMotion>true</DefaultMotion>
\t\t<DefaultOpacity>true</DefaultOpacity>
\t\t<DefaultMotionComponentID>1</DefaultMotionComponentID>
\t\t<DefaultOpacityComponentID>2</DefaultOpacityComponentID>
\t\t<ComponentChain Version="3">
\t\t\t<Components Version="1">
\t\t\t</Components>
\t\t</ComponentChain>
\t</VideoComponentChain>
\t<SubClip ObjectID="202" ClassID="e0c58dc9-dbdd-4166-aef7-5db7e3f22e84" Version="5">
\t\t<Clip ObjectRef="203"/>
\t\t<MasterClip ObjectURef="${mcUid}"/>
\t\t<Name>${safeXmlName}</Name>
\t\t<OrigChGrp>0</OrigChGrp>
\t</SubClip>
\t<VideoClip ObjectID="203" ClassID="9308dbef-2440-4acb-9ab2-953b9a4e82ec" Version="11">
\t\t<Clip Version="18">
\t\t\t<Node Version="1">
\t\t\t\t<Properties Version="1">
\t\t\t\t\t<BE.Prefs.SyntheticMedia.DefaultIsDropFrame>false</BE.Prefs.SyntheticMedia.DefaultIsDropFrame>
\t\t\t\t</Properties>
\t\t\t</Node>
\t\t\t<Source ObjectRef="204"/>
\t\t\t<ClipID>${subClipUuid}</ClipID>
\t\t\t<InPoint>0</InPoint>
\t\t\t<OutPoint>1270080000000</OutPoint>
\t\t</Clip>
\t</VideoClip>
\t<VideoMediaSource ObjectID="204" ClassID="e64ddf74-8fac-4682-8aa8-0e0ca2248949" Version="2">
\t\t<MediaSource Version="4">
\t\t\t<Content Version="10">
\t\t\t</Content>
\t\t\t<Media ObjectURef="${mediaUid}"/>
\t\t</MediaSource>
\t\t<OriginalDuration>10973491200000000</OriginalDuration>
\t</VideoMediaSource>
\t<MasterClip ObjectUID="${mcUid}" ClassID="fb11c33a-b0a9-4465-aa94-b6d5db2628cf" Version="11">
\t\t<LoggingInfo ObjectRef="205"/>
\t\t<Clips Version="1">
\t\t\t<Clip Index="0" ObjectRef="206"/>
\t\t</Clips>
\t\t<AudioClipChannelGroups ObjectRef="207"/>
\t\t<Name>${safeXmlName}</Name>
\t\t<MasterClipChangeVersion>1</MasterClipChangeVersion>
\t\t<AudioPreset>00000000-0000-0000-0000-000000000000</AudioPreset>
\t\t<DefMappingID>00000000-0000-0000-0000-000000000000</DefMappingID>
\t\t<IsAdjustmentLayer>true</IsAdjustmentLayer>
\t</MasterClip>
\t<ClipLoggingInfo ObjectID="205" ClassID="77ab7fdd-dcdf-465d-9906-7a330ca1e738" Version="8">
\t\t<CaptureMode>2</CaptureMode>
\t\t<ClipName>${safeXmlName}</ClipName>
\t\t<TimecodeFormat>104</TimecodeFormat>
\t\t<MediaFrameRate>10594584000</MediaFrameRate>
\t</ClipLoggingInfo>
\t<VideoClip ObjectID="206" ClassID="9308dbef-2440-4acb-9ab2-953b9a4e82ec" Version="11">
\t\t<Clip Version="18">
\t\t\t<Node Version="1">
\t\t\t\t<Properties Version="1">
\t\t\t\t\t<BE.Prefs.SyntheticMedia.DefaultIsDropFrame>false</BE.Prefs.SyntheticMedia.DefaultIsDropFrame>
\t\t\t\t</Properties>
\t\t\t</Node>
\t\t\t<Source ObjectRef="204"/>
\t\t\t<ClipID>${mcClipUuid}</ClipID>
\t\t\t<InPoint>0</InPoint>
\t\t\t<OutPoint>1270080000000</OutPoint>
\t\t\t<InUse>false</InUse>
\t\t</Clip>
\t</VideoClip>
\t<ClipChannelGroupVectorSerializer ObjectID="207" ClassID="a3127a8c-95d4-456e-a7f5-171b3f922426" Version="1">
\t</ClipChannelGroupVectorSerializer>
\t<Media ObjectUID="${mediaUid}" ClassID="7a5c103e-f3ac-4391-b6b4-7cc3d2f9a7ff" Version="27">
\t\t<VideoStream ObjectRef="208"/>
\t\t<ModificationState Encoding="base64" BinaryHash="82c86a68-ae7e-4513-72b1-ac990000001c"/>
\t\t<FilePath>1196574294</FilePath>
\t\t<ImplementationID>42008e7a-de6f-4270-96de-7e287abb9b4b</ImplementationID>
\t\t<Title>${safeXmlName}</Title>
\t\t<Infinite>true</Infinite>
\t\t<ConformedAudioRate>9223372036854775807</ConformedAudioRate>
\t\t<ContentAndMetadataState>00000000-0000-0000-0000-000000000000</ContentAndMetadataState>
\t\t<ActualMediaFilePath>1196574294</ActualMediaFilePath>
\t</Media>
\t<VideoStream ObjectID="208" ClassID="a36e4719-3ec6-4a0c-ab11-8b4aab377aa5" Version="19">
\t\t<FrameRate>10594584000</FrameRate>
\t\t<InputLUTSpecified>false</InputLUTSpecified>
\t\t<FrameRect>0,0,${width},${height}</FrameRect>
\t\t<Duration>10973491200000000</Duration>
\t\t<CodecType>1431194446</CodecType>
\t\t<IsStill>true</IsStill>
\t\t<IsContinuousTime>true</IsContinuousTime>
\t\t<AlphaType>1</AlphaType>
\t\t<AlphaInfoIsUncertain>true</AlphaInfoIsUncertain>
\t\t<FieldTypeIsUncertain>true</FieldTypeIsUncertain>
\t</VideoStream>
\t<ClipProjectItem ObjectUID="${clipItemUid}" ClassID="cb4e0ed7-aca1-4171-8525-e3658dec06dd" Version="1">
\t\t<ProjectItem Version="1">
\t\t\t<Node Version="1">
\t\t\t\t<Properties Version="1">
\t\t\t\t\t<Column.PropertyText.Label>BE.Prefs.LabelColors.5</Column.PropertyText.Label>
\t\t\t\t</Properties>
\t\t\t\t<ID>1000005</ID>
\t\t\t</Node>
\t\t\t<Name>${safeXmlName}</Name>
\t\t</ProjectItem>
\t\t<MasterClip ObjectURef="${mcUid}"/>
\t</ClipProjectItem>
</PremiereData>`;

  xml = xml.replace("</PremiereData>", adjObjectsXml);

  const outDir = path.join(os.homedir(), "Documents", "DropCut", "Templates");
  await fs.mkdir(outDir, { recursive: true });
  const slug = rawLayerName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  const suffix = slug && slug !== "Camada_de_Ajuste" ? `_${slug}` : "";
  const prprojPath = path.join(outDir, `DropCut_Camada_Ajuste_${width}x${height}${suffix}.prproj`);
  await fs.writeFile(prprojPath, zlib.gzipSync(Buffer.from(xml, "utf8")));

  return { prprojPath, sequenceGuid: seedSeqGuid };
}
