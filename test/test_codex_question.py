"""No OAuth account or chat required."""
from copy import deepcopy
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

api = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-question.py"))
Hold, forward = api["Hold"], api["forward"]
scope = ("thread", "f1", "wf9", "card", 10)
args = {"story": "card", "kind": "run", "question": 10}
row = dict(kind="question", run=10, question_id=10, story={"story": "card","title":"Test","reference":"#2"}, factory={"factory":"f1","name":"Lab"},
           workflow={"workflow":"wf9","name":"QA"}, on_you=True, delivery="chat", answer_args=args,
           answer_with=["answer_question"], since="now", prompt="Ready?", choices=["Yes","No"],
           question="Ready?\n\nChoices:\n1. Yes\n2. No", **{"for":"person"})


def inbox(rows):
    return {"view":"person","items":rows,"total":len(rows),"counts":{"for_person":len(rows)},
            "on_you":sum(x.get("on_you") is True for x in rows)}


def click(title, value):
    body = [{"questionItemId": json.dumps(["request_user_input_async","call_abc",0]), "question":title,"answer":value}]
    return {"type":"userMessage", "id":"reply", "content":[{"type":"text","text":
        "<send_user_message_question_reply>\n"+json.dumps(body)+"\n</send_user_message_question_reply>\n"}]}


class Questions(unittest.TestCase):
    def host(self, after=None):
        h = Mock()
        h.tool.side_effect = [inbox([row]),
                              inbox([deepcopy(row)] if after is None else after),
                              {"kind":"run","answered":True,"run":10,"question":10,"resumed":"runner"}]
        return h

    def test_click_sends_exactly_one_answer_on_both_choices(self):
        for choice in ["Yes", "No"]:
            h = self.host()
            msg = click("Test (#2)\n\nReady?\n\nChoose Yes or No to send that answer to CodeBook and let the waiting worker continue. "
                        "A written clarification leaves the question open.\n\nLab · QA · Run 10 · nonce", choice)
            h.call.side_effect = [{"data":[{"turnId":"t","item":{"id":"last"}}]},
                                  {"data":[{"turnId":"t","item":{**msg,"type":"agentMessage"}},
                                           {"turnId":"t","item":msg}]}]
            with patch('secrets.token_hex',return_value="nonce"), patch('time.sleep'), patch('builtins.print'):
                self.assertEqual(forward(h,*scope)["resumed"], "runner")
            self.assertEqual(h.call.call_args.args[1]["cursor"]["itemId"], "last")
            self.assertEqual(h.tool.call_count,3)
            h.tool.assert_called_with("answer_question",**args,answer=choice)

    def test_stale_duplicate_scope_permission_action_or_prompt_never_sent(self):
        for after in [[],[row,row]]+[[dict(row,**m)] for m in (
            dict(on_you=False),dict(factory={"factory":"f2"}), dict(workflow={"workflow":"wf2"}),
            dict(story={"story":"other"}),dict(run=11),dict(since="later"),dict(question_id=11),
            dict(choices=["No","Yes"]),dict(answer_args={**args,"approve":True}),dict(decision_id=10),
            dict(proposed_action={"tool":"delete_card"}),dict(prompt="Changed?"),dict(answer_with=[]))]:
            h=self.host(after)
            with patch.dict(forward.__globals__,listen=lambda *a:"Yes"), self.assertRaises(Hold):
                forward(h,*scope)
            self.assertEqual(h.tool.call_count,2)

    def test_rejects_wrong_turn_and_unstructured_input(self):
        for item in [click("other","Yes"),click("same","Maybe"),{**click("same","Yes"),"type":"mcpToolCall"},
                     {"type":"userMessage","content":[{"type":"text","text":"Yes"}]}]:
            self.assertIsNone(api["native_reply"](item,"same"))
        h = self.host()
        h.call.side_effect=[{"data":[{"turnId":"t","item":{"id":"id"}}]},
                            {"data":[{"turnId":"other","item":click("same","Yes")}]}]
        with patch("time.sleep"),patch("builtins.print"),self.assertRaises(Hold):
            forward(h,*scope)
        self.assertEqual(h.tool.call_count,1)

    def test_clarification_never_submits_or_resumes(self):
        h = self.host()
        h.call.side_effect = [{"data": [{"turnId": "t", "item": {"id": "last"}}]},
                              {"data": [{"turnId": "t", "item": click("Question", "Please explain")}]}]
        with patch("time.sleep"), patch("builtins.print"), self.assertRaisesRegex(Hold, "No matching"):
            api["listen"](h, "thread", "Question")
        h.tool.assert_not_called()

    @patch("time.sleep")
    def test_interrupted_recheck_uses_fresh_item_and_writes_only_once(self, sleep):
        for after in [inbox([row]), inbox([]), inbox([dict(row, since="new")]), OSError()]:
            h = self.host()
            h.tool.side_effect = [inbox([row]), OSError(), after,
                                  {"kind":"run","answered":True,"run":10,"question":10,"resumed":"runner"}]
            with patch.dict(forward.__globals__, listen=lambda *a: "Yes"):
                if after == inbox([row]):
                    self.assertEqual(forward(h, *scope)["status"], "answered")
                else:
                    with self.assertRaises(Hold):
                        forward(h, *scope)
            self.assertEqual([c.args[0] for c in h.tool.call_args_list],
                             ["needs_you"]*3 + (["answer_question"] if after == inbox([row]) else []))

    def test_uncertain_write_never_retried(self):
        h=self.host()
        h.tool.side_effect=[inbox([row])]*2+[Hold("lost response")]
        with patch.dict(forward.__globals__,listen=lambda *a:"Yes"),self.assertRaisesRegex(Hold,'Do not retry'):
            forward(h,*scope)
        self.assertEqual(h.tool.call_count,3)

if __name__=="__main__":
    unittest.main()
