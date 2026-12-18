import { type Model, type ModelResponse, Usage } from '@openai/agents';

export type Reply = {
  calls: { id: string; name: string; arguments: Record<string, unknown> }[];
  report?: unknown;
};

// The SDK executes the calls. The script only supplies the next model response.
export function scriptedModel(replies: Reply[]): Model {
  let index = 0;
  return {
    async getResponse(): Promise<ModelResponse> {
      const reply = replies[Math.min(index++, replies.length - 1)];
      const usage = new Usage({ requests: 1 });
      if (reply?.calls.length) {
        return {
          usage,
          output: reply.calls.map(call => ({
            type: 'function_call', name: call.name, callId: `${index}-${call.id}`,
            arguments: JSON.stringify(call.name === 'read_file' ? { from: null, to: null, ...call.arguments } : call.arguments), status: 'completed',
          })),
        };
      }
      return {
        usage,
        output: [{
          type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(reply?.report ?? null) }],
        }],
      };
    },
    getStreamedResponse() { throw new Error('Scripts use non-streaming calls'); },
  };
}
